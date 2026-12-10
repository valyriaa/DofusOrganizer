
#define WIN32_NO_STATUS
#include <napi.h>
#include <windows.h>
#include <tlhelp32.h>
#include <string>
#include <thread>
#include <iostream>
#include <winternl.h>
#include <vector>
#include <map>
#include <iostream>
#include <basetsd.h>
#include <cstdint>
#include <set>
#include <psapi.h>
#include <winternl.h>
#include <cstddef>
#include <algorithm>
#include <utility>
#include <cwctype>

static std::string g_logPath;

typedef NTSTATUS(NTAPI *PNtQueryInformationProcess)(
    HANDLE,
    PROCESSINFOCLASS,
    PVOID,
    ULONG,
    PULONG);

std::wstring GetProcessCommandLine(DWORD pid)
{
    std::wstring result;

    HANDLE hProcess = OpenProcess(
        PROCESS_QUERY_INFORMATION | PROCESS_VM_READ,
        FALSE,
        pid);

    if (!hProcess)
        return result;

    HMODULE hNtdll = GetModuleHandleW(L"ntdll.dll");
    if (!hNtdll)
    {
        CloseHandle(hProcess);
        return result;
    }

    auto NtQueryInformationProcess =
        (PNtQueryInformationProcess)GetProcAddress(hNtdll, "NtQueryInformationProcess");

    if (!NtQueryInformationProcess)
    {
        CloseHandle(hProcess);
        return result;
    }

    PROCESS_BASIC_INFORMATION pbi{};
    ULONG retLen = 0;

    if (NtQueryInformationProcess(
            hProcess,
            ProcessBasicInformation,
            &pbi,
            sizeof(pbi),
            &retLen) != 0)
    {
        CloseHandle(hProcess);
        return result;
    }

    PEB peb{};
    ReadProcessMemory(hProcess, pbi.PebBaseAddress, &peb, sizeof(peb), nullptr);

    RTL_USER_PROCESS_PARAMETERS params{};
    ReadProcessMemory(hProcess, peb.ProcessParameters, &params, sizeof(params), nullptr);

    std::wstring buffer;
    buffer.resize(params.CommandLine.Length / sizeof(wchar_t));

    ReadProcessMemory(
        hProcess,
        params.CommandLine.Buffer,
        buffer.data(),
        params.CommandLine.Length,
        nullptr);

    CloseHandle(hProcess);

    return buffer;
}

bool IsMyAppJavaProcess(DWORD pid) 
{
    std::wstring cmd = GetProcessCommandLine(pid);
      if (cmd.empty())
        return false;

    if (
        cmd.find(L"com.ankamagames.wakfu.client.WakfuClient") != std::wstring::npos
     )
        return true;

    return false;
}

bool IsRetroNetworkProcess(DWORD pid)
{
    std::wstring cmd = GetProcessCommandLine(pid);

    if (cmd.empty())
        return false;

    if (
        cmd.find(L"--service-sandbox-type=network") != std::wstring::npos
     )
        return true;

    return false;
}

bool IsRetroMainProcess(DWORD pid)
{
    std::wstring cmd = GetProcessCommandLine(pid);

    if (cmd.empty())
        return false;

    // Electron's browser process has no --type argument (or explicitly uses
    // --type=browser). Renderer, GPU and utility processes must not receive
    // the debugging switch independently.
    return cmd.find(L"--type=") == std::wstring::npos ||
           cmd.find(L"--type=browser") != std::wstring::npos;
}

bool HasRetroDebuggingPort(DWORD pid, unsigned short port)
{
    if (!port)
        return false;

    const std::wstring commandLine = GetProcessCommandLine(pid);
    const std::wstring expected = L"--remote-debugging-port=" + std::to_wstring(port);
    size_t position = commandLine.find(expected);
    if (position == std::wstring::npos)
        return false;

    const size_t end = position + expected.size();
    return end == commandLine.size() || commandLine[end] == L' ' || commandLine[end] == L'\t';
}

ULONGLONG FileTimeValue(const FILETIME &time)
{
    ULARGE_INTEGER value{};
    value.LowPart = time.dwLowDateTime;
    value.HighPart = time.dwHighDateTime;
    return value.QuadPart;
}

bool ProcessStartedAfter(DWORD pid, const FILETIME &watchStartedAt)
{
    HANDLE hProcess = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
    if (!hProcess)
        return false;

    FILETIME creationTime{}, exitTime{}, kernelTime{}, userTime{};
    const bool queried = GetProcessTimes(hProcess, &creationTime, &exitTime, &kernelTime, &userTime) != 0;
    CloseHandle(hProcess);
    return queried && FileTimeValue(creationTime) >= FileTimeValue(watchStartedAt);
}

struct ProcessCandidate
{
    DWORD pid;
    DWORD parentPid;
    DWORD launcherPid;
    bool isElectronMain;
};

struct ProcessNotification
{
    DWORD pid;
    DWORD parentPid;
    DWORD launcherPid;
    unsigned short cdpPort;
    bool isElectronMain;
    bool cdpPortPresent;
};

static void initLogPath()
{
    if (!g_logPath.empty())
        return;

    char exePath[MAX_PATH]{};
    GetModuleFileNameA(NULL, exePath, MAX_PATH);

    for (int i = (int)strlen(exePath) - 1; i >= 0; --i)
    {
        if (exePath[i] == '\\' || exePath[i] == '/')
        {
            exePath[i + 1] = 0;
            break;
        }
    }

    g_logPath = std::string(exePath) + "capture_log_mod.txt";
}

void log(const char *fmt, ...)
{
    initLogPath();

    FILE *f = fopen(g_logPath.c_str(), "a");
    if (!f)
        return;

    va_list args;
    va_start(args, fmt);
    vfprintf(f, fmt, args);
    va_end(args);

    fprintf(f, "\n");
    fclose(f);
}

class ProcessWatcherWorker : public Napi::AsyncWorker
{
public:
    ProcessWatcherWorker(const std::wstring &targetName, Napi::Function &callback, unsigned short cdpPort)
        : Napi::AsyncWorker(callback), targetName_(targetName), pid_(0), cdpPort_(cdpPort), cancelled_(false)
    {
        GetSystemTimeAsFileTime(&watchStartedAt_);
        tsfn_ = Napi::ThreadSafeFunction::New(
            Env(),
            callback,
            "process-watcher",
            0,
            1);
    }

    ~ProcessWatcherWorker()
    {
        tsfn_.Release();
    }

    void Execute() override
    {
        log("waiting process...");

        while (!cancelled_)
        {
            HANDLE snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if (snapshot == INVALID_HANDLE_VALUE)
            {
                Sleep(200);
                continue;
            }

            std::vector<ProcessCandidate> matches;
            std::map<DWORD, std::pair<DWORD, std::wstring>> processTree;
            PROCESSENTRY32W entry;
            entry.dwSize = sizeof(entry);

            if (Process32FirstW(snapshot, &entry))
            {
                do
                {
                    DWORD pid = entry.th32ProcessID;
                    processTree[pid] = {entry.th32ParentProcessID, entry.szExeFile};

                    if (_wcsicmp(targetName_.c_str(), entry.szExeFile) == 0)
                    {
                        if (_wcsicmp(targetName_.c_str(), L"Dofus Retro.exe") == 0)
                        {
                            if (IsRetroNetworkProcess(pid))
                                matches.push_back({pid, entry.th32ParentProcessID, 0, false});
                            else if (cdpPort_ > 0 && IsRetroMainProcess(pid))
                                matches.push_back({pid, entry.th32ParentProcessID, 0, true});
                            continue;
                        }
                        matches.push_back({pid, entry.th32ParentProcessID, 0, false});
                    }

                    if (_wcsicmp(targetName_.c_str(), L"Wakfu.exe") == 0 && IsMyAppJavaProcess(pid))
                    {
                       matches.push_back({pid, entry.th32ParentProcessID, 0, false});
                    }

                } while (Process32NextW(snapshot, &entry));
            }

            CloseHandle(snapshot);

            for (auto &match : matches)
            {
                DWORD ancestorPid = match.parentPid;
                for (int depth = 0; ancestorPid && depth < 8; ++depth)
                {
                    const auto parent = processTree.find(ancestorPid);
                    if (parent == processTree.end())
                        break;

                    std::wstring parentName = parent->second.second;
                    std::transform(parentName.begin(), parentName.end(), parentName.begin(),
                                   [](wchar_t ch) { return static_cast<wchar_t>(std::towlower(ch)); });
                    if (parentName.find(L"ankama") != std::wstring::npos)
                    {
                        // Prefer the closest Ankama process; it is the likely
                        // owner of the CreateProcess call for the game.
                        match.launcherPid = ancestorPid;
                        break;
                    }

                    ancestorPid = parent->second.first;
                }
            }

            std::stable_sort(matches.begin(), matches.end(), [](const ProcessCandidate &left, const ProcessCandidate &right)
                             { return left.isElectronMain && !right.isElectronMain; });

            for (const ProcessCandidate &match : matches)
            {
                const DWORD pid = match.pid;
                const DWORD parentPid = match.parentPid;
                const DWORD launcherPid = match.launcherPid;
                const bool isElectronMain = match.isElectronMain;
                if (cancelled_)
                    break;

                if (seen_.count(pid))
                    continue;

                seen_.insert(pid);

                log("found process %u", pid);

                HANDLE hThreadSnap = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0);
                if (hThreadSnap == INVALID_HANDLE_VALUE)
                {
                    log("failed to create thread snapshot for pid %u", pid);
                    continue;
                }

                bool suspendedAny = false;
                THREADENTRY32 te;
                te.dwSize = sizeof(te);

                log("suspending threads for pid %u", pid);

                if (Thread32First(hThreadSnap, &te))
                {
                    do
                    {
                        if (te.th32OwnerProcessID == pid)
                        {
                            HANDLE hThread = OpenThread(THREAD_SUSPEND_RESUME, FALSE, te.th32ThreadID);
                            if (hThread)
                            {
                                if (SuspendThread(hThread) != (DWORD)-1)
                                {
                                    suspendedAny = true;
                                }
                                CloseHandle(hThread);
                            }
                        }
                    } while (Thread32Next(hThreadSnap, &te));
                }

                CloseHandle(hThreadSnap);

                log("thread suspended for pid %u: %d", pid, suspendedAny ? 1 : 0);

                if (suspendedAny)
                {
                    bool cdpPortPresent = false;
                    if (isElectronMain)
                    {
                        const bool createdWhileWatching = ProcessStartedAfter(pid, watchStartedAt_);
                        cdpPortPresent = createdWhileWatching && HasRetroDebuggingPort(pid, cdpPort_);
                        log("Retro main pid %u created during watch: %d; startup CDP flag present: %d; launcher ancestor %u",
                            pid, createdWhileWatching ? 1 : 0, cdpPortPresent ? 1 : 0, launcherPid);
                    }

                    ProcessNotification *notification = new ProcessNotification{
                        pid, parentPid, launcherPid, cdpPort_, isElectronMain, cdpPortPresent};
                    napi_status status = tsfn_.NonBlockingCall(notification, [](Napi::Env env, Napi::Function jsCallback, ProcessNotification *item)
                                          {
                        jsCallback.Call({env.Null(),
                                         Napi::Number::New(env, item->pid),
                                         Napi::Number::New(env, item->cdpPort),
                                         Napi::Boolean::New(env, item->isElectronMain),
                                         Napi::Number::New(env, item->parentPid),
                                         Napi::Boolean::New(env, item->cdpPortPresent),
                                         Napi::Number::New(env, item->launcherPid)});
                        delete item; });
                    if (status != napi_ok)
                        delete notification;
                }
            }

            Sleep(200);
        }
    }

    void OnOK() override
    {
        log("listening stopped.");
    }

    void Cancel()
    {
        cancelled_ = true;
        try
        {
            tsfn_.Release();
        }
        catch (...)
        {
        }
        log("listening stopped (cancelled).");
        SetError("cancelled");
    }

    void OnError(const Napi::Error &e) override
    {
        if (std::string(e.Message()) == "cancelled")
        {
            Callback().Call({Napi::Error::New(Env(), "Watcher aborted").Value(), Env().Undefined()});
            return;
        }
        Callback().Call({e.Value(), Env().Undefined()});
    }

private:
    std::wstring targetName_;
    DWORD pid_;
    unsigned short cdpPort_;
    FILETIME watchStartedAt_{};
    Napi::ThreadSafeFunction tsfn_;
    std::set<DWORD> seen_;
    bool cancelled_;
    std::map<std::wstring, std::wstring> env_;
};

Napi::Value WaitForProcessJS(const Napi::CallbackInfo &info)
{
    Napi::Env env = info.Env();

    if (info.Length() < 3 || !info[0].IsString() || !info[1].IsFunction())
    {
        Napi::TypeError::New(env, "Expected process name, callback, and signal").ThrowAsJavaScriptException();
        return env.Null();
    }

    std::string target = info[0].As<Napi::String>().Utf8Value();
    std::wstring wtarget(target.begin(), target.end());
    Napi::Function cb = info[1].As<Napi::Function>();
    Napi::Value signal = info[2];

    unsigned short cdpPort = 0;
    if (info.Length() > 3 && info[3].IsNumber())
    {
        const std::uint32_t requestedPort = info[3].As<Napi::Number>().Uint32Value();
        if (requestedPort > 0 && requestedPort <= 65535)
            cdpPort = static_cast<unsigned short>(requestedPort);
    }

    ProcessWatcherWorker *worker = new ProcessWatcherWorker(wtarget, cb, cdpPort);

    if (signal.IsObject())
    {
        Napi::Object signalObj = signal.As<Napi::Object>();
        Napi::Function onAbort = Napi::Function::New(env, [worker](const Napi::CallbackInfo &info)
                                                     { worker->Cancel(); });
        signalObj.Get("addEventListener").As<Napi::Function>().Call(signalObj, {Napi::String::New(env, "abort"), onAbort});
    }

    worker->Queue();
    return env.Undefined();
}

Napi::Value ResumeProcess(const Napi::CallbackInfo &info)
{
    Napi::Env env = info.Env();

    if (info.Length() < 1 || !info[0].IsNumber())
    {
        Napi::TypeError::New(env, "pid expected").ThrowAsJavaScriptException();
        return env.Undefined();
    }

    DWORD pid = static_cast<DWORD>(info[0].As<Napi::Number>().Uint32Value());

    HANDLE hThreadSnap = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0);
    if (hThreadSnap == INVALID_HANDLE_VALUE)
        return env.Undefined();

    THREADENTRY32 te;
    te.dwSize = sizeof(te);

    if (Thread32First(hThreadSnap, &te))
    {
        do
        {
            if (te.th32OwnerProcessID == pid)
            {
                HANDLE hThread = OpenThread(THREAD_SUSPEND_RESUME, FALSE, te.th32ThreadID);
                if (hThread)
                {
                    while (ResumeThread(hThread) > 0)
                        ;
                    CloseHandle(hThread);
                }
            }
        } while (Thread32Next(hThreadSnap, &te));
    }

    CloseHandle(hThreadSnap);
    return env.Undefined();
}

Napi::Object Init(Napi::Env env, Napi::Object exports)
{
    exports.Set("WaitForProcess", Napi::Function::New(env, WaitForProcessJS));
    exports.Set("ResumeProcess", Napi::Function::New(env, ResumeProcess));
    return exports;
}

NODE_API_MODULE(process_watcher, Init);
