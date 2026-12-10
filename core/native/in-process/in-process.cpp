#define WINVER 0x0602
#define _WIN32_WINNT 0x0602

#define WIN32_LEAN_AND_MEAN
#define _WINSOCKAPI_

#include <d3d11.h>
#include <dxgi.h>
#include <dxgi1_2.h>
#include <vector>
#include <mutex>
#include <iostream>
#include "MinHook.h"
#include <cstdio>
#include <string>
#include <dxgi1_4.h>
#include <d3d12.h>
#include <algorithm>
#include <tlhelp32.h>
#include <functional>
#include <vector>
#include <map>
#include <wrl.h>
#include <cstdint>
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <windowsx.h>
#include <unordered_map>
#include <unordered_set>
#include <codecvt>
#include <locale>
#include <cstdlib>
#include <cstring>
#include <numeric>
#include <set>
#include <sstream>

#pragma comment(lib, "Ws2_32.lib")

using Microsoft::WRL::ComPtr;

#pragma comment(lib, "d3d11.lib")
#pragma comment(lib, "dxgi.lib")

#define FIELD_ATTRIBUTE_PUBLIC 0x0006
#define FIELD_ATTRIBUTE_STATIC 0x0010
#define FIELD_ATTRIBUTE_LITERAL 0x40
#define TYPE_ATTRIBUTE_SEALED 0x00000100
#define TYPE_ATTRIBUTE_NESTED_PUBLIC = 0x00000002
#define TYPE_ATTRIBUTE_NESTED_PRIVATE = 0x00000003
#define TYPE_ATTRIBUTE_NESTED_FAMILY = 0x00000004
#define TYPE_ATTRIBUTE_NESTED_ASSEMBLY = 0x00000005
#define TYPE_ATTRIBUTE_NESTED_FAM_AND_ASSEM = 0x00000006
#define TYPE_ATTRIBUTE_NESTED_FAM_OR_ASSEM = 0x00000007
#define METHOD_ATTRIBUTE_PUBLIC 0x0006
#define METHOD_ATTRIBUTE_STATIC 0x0010
#define METHOD_ATTRIBUTE_VIRTUAL 0x0040
#define METHOD_ATTRIBUTE_ABSTRACT 0x0400

template <typename T>
inline void SAFE_RELEASE_PTR(T *&p)
{
    if (p)
    {
        p->Release();
        p = nullptr;
    }
}

#define SAFE_RELEASE(x) \
    if (x)              \
    {                   \
        (x)->Release(); \
        (x) = nullptr;  \
    }

typedef HRESULT(__stdcall *PresentFn)(IDXGISwapChain *, UINT, UINT);
typedef HRESULT(__stdcall *CreateSwapChainFn)(IDXGIFactory *, IUnknown *, DXGI_SWAP_CHAIN_DESC *, IDXGISwapChain **);
typedef HRESULT(__stdcall *CreateSwapChain1Fn)(IDXGIFactory1 *, IUnknown *, DXGI_SWAP_CHAIN_DESC1 *, IDXGISwapChain1 **);
typedef HRESULT(__stdcall *CreateSwapChainForHwndFn)(IDXGIFactory2 *, IUnknown *, HWND, DXGI_SWAP_CHAIN_DESC1 *, DXGI_SWAP_CHAIN_FULLSCREEN_DESC *, IDXGIOutput *, IDXGISwapChain1 **);
typedef int(WSAAPI *pfnWSASend)(
    SOCKET s,
    LPWSABUF lpBuffers,
    DWORD dwBufferCount,
    LPDWORD lpNumberOfBytesSent,
    DWORD dwFlags,
    LPWSAOVERLAPPED lpOverlapped,
    LPWSAOVERLAPPED_COMPLETION_ROUTINE lpCompletionRoutine);

typedef int(WSAAPI *connect_t)(
    SOCKET s,
    const struct sockaddr *name,
    int namelen);

typedef int(WSAAPI *GetAddrInfoW_t)(
    PCWSTR,
    PCWSTR,
    const ADDRINFOW *,
    PADDRINFOW *);

GetAddrInfoW_t real_GetAddrInfoW = nullptr;

struct CaptureResult
{
    uint8_t *buffer = nullptr;
    uint32_t size = 0;
    uint32_t width = 0;
    uint32_t height = 0;
    uint32_t rowPitch = 0;
};

class D3D12FrameGrabber
{
public:
    D3D12FrameGrabber() = default;
    ~D3D12FrameGrabber() { Shutdown(); }

    bool Init(IDXGISwapChain *swapchain);

    bool Capture(uint8_t **outBuffer, uint32_t *sizeOut, uint32_t *wOut, uint32_t *hOut, uint32_t *pOut, UINT timeoutMs = 5000);

    void Shutdown();

private:
    IDXGISwapChain *m_swapchain = nullptr;
    ComPtr<ID3D12Device> m_device;
    ComPtr<ID3D12CommandQueue> m_cmdQueue;
    ComPtr<ID3D12CommandAllocator> m_cmdAlloc;
    ComPtr<ID3D12GraphicsCommandList> m_cmdList;
    ComPtr<ID3D12Fence> m_fence;
    HANDLE m_fenceEvent = nullptr;
    UINT64 m_fenceValue = 1;
    ComPtr<ID3D12Resource> m_readback;
    UINT64 m_readbackSize = 0;
    UINT32 m_rowPitch = 0;
    UINT32 m_width = 0;
    UINT32 m_height = 0;
    D3D12_PLACED_SUBRESOURCE_FOOTPRINT m_footprint = {};
    UINT m_numRows = 0;
};

static std::string g_logPath;
static RECT g_originalRect;
static LONG_PTR g_originalExStyle = 0;
static BYTE g_originalAlpha = 255;
static bool g_saved = false;
static bool initial_packet_sent = false;

WNDPROC g_originalWndProc = nullptr;

static IDXGISwapChain *g_swapchain = nullptr;
static ID3D11Device *g_device = nullptr;
static ID3D11DeviceContext *g_context = nullptr;
static std::vector<uint8_t> g_frame;
static uint32_t g_w = 0, g_h = 0;
static std::mutex g_lock;
static std::map<std::wstring, std::wstring> envMap;

PresentFn oPresent = nullptr;
HWND oHwnd = nullptr;

typedef void (*CaptureCallbackPtr)(const wchar_t *envBlock, size_t byteSize);
typedef void (*EventFuncPtr)(UINT msg, UINT wParam, LONG lParam);
typedef void (*VisibilityEventFuncPtr)(int isVisible);
typedef bool (*OnConnectFunctionPtr)(
    const char *host,
    int port,

    char *outHost,
    int outHostSize,

    int *outPort);

typedef int(WINAPI *WSAConnect_t)(
    SOCKET,
    const sockaddr *,
    int,
    LPWSABUF,
    LPWSABUF,
    LPQOS,
    LPQOS);

typedef int (*OnResolveFunc)(
    const char *host,
    char *newHost,
    int newHostSize);

typedef int(WSAAPI *recv_t)(
    SOCKET,
    char *,
    int,
    int);

typedef int(WINAPI *WSARecv_t)(
    SOCKET s,
    LPWSABUF lpBuffers,
    DWORD dwBufferCount,
    LPDWORD lpNumberOfBytesRecvd,
    LPDWORD lpFlags,
    LPWSAOVERLAPPED lpOverlapped,
    LPWSAOVERLAPPED_COMPLETION_ROUTINE lpCompletionRoutine);

typedef int(WINAPI *recvfrom_t)(
    SOCKET s,
    char *buf,
    int len,
    int flags,
    sockaddr *from,
    int *fromlen);

typedef int(WINAPI *WSARecvFrom_t)(
    SOCKET s,
    LPWSABUF lpBuffers,
    DWORD dwBufferCount,
    LPDWORD lpNumberOfBytesRecvd,
    LPDWORD lpFlags,
    sockaddr *lpFrom,
    LPINT lpFromlen,
    LPWSAOVERLAPPED lpOverlapped,
    LPWSAOVERLAPPED_COMPLETION_ROUTINE lpCompletionRoutine);

typedef int(WSAAPI *closesocket_t)(SOCKET);
closesocket_t real_closesocket = nullptr;

struct ConnInfo
{
    std::string ip;
    int port;
};

typedef void Il2CppImage;
typedef void Il2CppType;
typedef void Il2CppObject;
typedef void Il2CppArray;
typedef void Il2CppClass;
typedef void *Il2CppAssembly;
typedef void PropertyInfo;
typedef void FieldInfo;
typedef void MethodInfo;
typedef uint16_t Il2CppChar;
typedef struct Il2CppString Il2CppString;

typedef void *(*il2cpp_domain_get_t)();
typedef void *(*il2cpp_thread_attach_t)(void *);
typedef void *(*il2cpp_thread_detach_t)(void *);
typedef void *(*il2cpp_class_from_name_t)(void *, const char *, const char *);
typedef MethodInfo *(*il2cpp_class_get_method_from_name_t)(void *, const char *, int);
typedef Il2CppAssembly **(*il2cpp_domain_get_assemblies_t)(void *domain, size_t *size);

typedef Il2CppImage *(*il2cpp_assembly_get_image_t)(Il2CppAssembly *assembly);
typedef const char *(*il2cpp_image_get_name_t)(Il2CppImage *image);

typedef void *(*il2cpp_resolve_icall_t)(const char *name);
typedef size_t (*il2cpp_image_get_class_count_t)(Il2CppImage *image);
typedef Il2CppClass *(*il2cpp_image_get_class_t)(Il2CppImage *image, size_t index);
typedef const char *(*il2cpp_class_get_name_t)(Il2CppClass *klass);
typedef const char *(*il2cpp_class_get_namespace_t)(Il2CppClass *klass);
typedef const char *(*il2cpp_class_get_assemblyname_t)(Il2CppClass *klass);
typedef uint32_t (*il2cpp_class_get_flags_t)(Il2CppClass *klass);
typedef Il2CppType *(*il2cpp_class_get_type_t)(Il2CppClass *klass);
typedef Il2CppObject *(*il2cpp_type_get_object_t)(Il2CppType *type);
typedef Il2CppClass *(*il2cpp_class_from_system_type_t)(Il2CppObject *type);
typedef PropertyInfo *(*il2cpp_class_get_property_from_name_t)(Il2CppClass *, const char *);
typedef MethodInfo *(*il2cpp_property_get_get_method_t)(PropertyInfo *);
typedef Il2CppObject *(*il2cpp_runtime_invoke_t)(MethodInfo *, void *, void **, Il2CppObject **);
typedef Il2CppClass *(*il2cpp_object_get_class_t)(Il2CppObject *);
typedef PropertyInfo *(*il2cpp_class_get_properties_t)(Il2CppClass *klass, void **iter);
typedef Il2CppClass *(*il2cpp_property_get_return_type_t)(PropertyInfo *prop);
typedef const char *(*il2cpp_type_get_name_t)(Il2CppType *type);
typedef MethodInfo *(*il2cpp_class_get_methods_t)(Il2CppClass *klass, void **iter);
typedef Il2CppClass *(*il2cpp_method_get_return_type_t)(MethodInfo *method);
typedef const char *(*il2cpp_method_get_name_t)(MethodInfo *method);
typedef bool (*il2cpp_method_is_static_t)(MethodInfo *);
typedef Il2CppClass *(*il2cpp_method_get_class_t)(MethodInfo *method);
typedef int (*il2cpp_method_get_flags_t)(MethodInfo *method, uint32_t *iflags);
typedef FieldInfo *(*il2cpp_class_get_fields_t)(Il2CppClass *klass, void **iter);
typedef Il2CppType *(*il2cpp_field_get_type_t)(FieldInfo *field);
typedef const char *(*il2cpp_field_get_name_t)(FieldInfo *field);
typedef const char *(*il2cpp_property_get_name_t)(PropertyInfo *prop);
typedef void (*il2cpp_runtime_class_init_t)(Il2CppClass *klass);
typedef uint32_t (*il2cpp_field_get_flags_t)(FieldInfo *field);
typedef MethodInfo *(*il2cpp_class_get_methods_t)(Il2CppClass *klass, void **iter);
typedef Il2CppClass *(*il2cpp_class_from_type_t)(Il2CppType *type);
typedef uint32_t (*il2cpp_property_get_flags_t)(PropertyInfo *prop);
typedef void (*il2cpp_field_static_get_value_t)(FieldInfo *field, void *value);
typedef int (*il2cpp_method_get_param_count_t)(const MethodInfo *method);
typedef Il2CppChar *(*il2cpp_string_chars_t)(Il2CppString *str);
typedef int (*il2cpp_string_length_t)(Il2CppString *str);
typedef bool (*il2cpp_method_is_generic_t)(const MethodInfo *method);
typedef bool (*il2cpp_method_is_inflated_t)(const MethodInfo *method);
typedef Il2CppObject *(*il2cpp_object_new_t)(Il2CppClass *klass);
typedef void (*il2cpp_field_get_value_t)(Il2CppObject *obj, FieldInfo *field, void *value);
typedef Il2CppType *(*il2cpp_method_get_param_t)(MethodInfo *method, uint32_t index);
typedef FieldInfo *(*il2cpp_class_get_field_from_name_t)(Il2CppClass *klass, const char *name);
typedef bool (*il2cpp_class_is_assignable_from_t)(Il2CppClass *target, Il2CppClass *klass);
typedef uint32_t (*il2cpp_type_get_attrs_t)(const Il2CppType *type);
typedef Il2CppClass *(*il2cpp_property_get_parent_t)(PropertyInfo *);
typedef bool (*il2cpp_class_is_enum_t)(Il2CppClass *);
typedef MethodInfo *(*il2cpp_property_get_set_method_t)(PropertyInfo *);
typedef void *(*il2cpp_object_unbox_t)(Il2CppObject *);
typedef bool (*il2cpp_class_has_attribute_t)(Il2CppClass *klass, Il2CppClass *attr_class);
typedef bool (*il2cpp_method_has_attribute_t)(MethodInfo *method, Il2CppClass *attr_class);
typedef const Il2CppImage *(*il2cpp_get_corlib_t)();
typedef Il2CppClass *(*il2cpp_class_get_nested_types_t)(Il2CppClass *klass, void **iter);
typedef Il2CppClass *(*il2cpp_class_get_declaring_type_t)(Il2CppClass *klass);
typedef Il2CppObject *(*Bluz_t)(Il2CppObject *self, Il2CppObject *arg);
typedef Il2CppObject *(*Bluz_paramterless_t)(Il2CppObject *self);
typedef Il2CppObject *(*Bluz_TwoParams_t)(Il2CppObject *self, Il2CppObject *arg, Il2CppObject *arg2);
typedef Il2CppObject *(*Bluz_ThreeParams_t)(Il2CppObject *self, Il2CppObject *arg, Il2CppObject *arg2, Il2CppObject *arg3);
typedef Il2CppObject *(*Bluz_FourParams_t)(Il2CppObject *self, Il2CppObject *arg, Il2CppObject *arg2, Il2CppObject *arg3, Il2CppObject *arg4);
typedef Il2CppObject *(*Bluz_FiveParams_t)(Il2CppObject *self, Il2CppObject *arg, Il2CppObject *arg2, Il2CppObject *arg3, Il2CppObject *arg4, Il2CppObject *arg5);

struct HookEntry
{
    void *target;
    void *original;
    MethodInfo *method;
    const char *name;
};

struct MethodData
{
    MethodInfo *method;
    const char *hook_key;
};

struct ParserInternalStateView
{
    int bufferPos;
    int bufferSize;
    int bufferSizeAfterLimit;
    int currentLimit;
    int totalBytesRetired;
    int recursionDepth;
    uint8_t segmentedBufferHelper[0x48];
    uint32_t lastTag;
    uint32_t nextTag;
    bool hasNextTag;
    int sizeLimit;
    int recursionLimit;
    bool discardUnknownFields;
    void *extensionRegistry;
};

struct PropertyTypeRenderResult
{
    char *propertyType;
    std::vector<std::string> imports;
};

struct PropertyInfoData
{
    MethodInfo *getter;
    Il2CppType *retType;
    Il2CppClass *retKlass;
    PropertyTypeRenderResult prop;
    std::set<std::string> declaredTypes;
    const char *propertyTypeName;
    const char *propertyClassName;
    const char *propertyName;
    bool isEnum;
    bool is_obsolete;
    bool is_writable;
    bool is_nested;
};

struct Il2cppProtoField
{
    int id;
    PropertyInfoData prop;
    const char *name;
    bool isObsolete;
    bool hasHasProp;
};

struct Il2cppProtoMessage
{
    std::string messageName;
    std::string packageName;
    std::set<std::string> imports;
    std::set<std::string> declarations;
    std::string fullName;
    std::vector<Il2cppProtoField> fields;
    std::vector<Il2cppProtoField> unknownFields;
    std::unordered_map<std::string, std::vector<int>> oneOfs;
};

typedef struct
{
    char *name;
    int value;
} ProtoEnumEntry;

il2cpp_object_get_class_t il2cpp_object_get_class = nullptr;
il2cpp_class_get_name_t il2cpp_class_get_name = nullptr;
il2cpp_class_get_fields_t il2cpp_class_get_fields = nullptr;
il2cpp_field_get_type_t il2cpp_field_get_type = nullptr;
il2cpp_type_get_name_t il2cpp_type_get_name = nullptr;
il2cpp_field_get_name_t il2cpp_field_get_name = nullptr;
il2cpp_class_get_properties_t il2cpp_class_get_properties = nullptr;
il2cpp_property_get_get_method_t il2cpp_property_get_get_method = nullptr;
il2cpp_property_get_name_t il2cpp_property_get_name = nullptr;
il2cpp_method_get_return_type_t il2cpp_method_get_return_type = nullptr;
il2cpp_method_get_flags_t il2cpp_method_get_flags = nullptr;
il2cpp_class_get_flags_t il2cpp_class_get_flags = nullptr;
il2cpp_class_get_namespace_t il2cpp_class_get_namespace = nullptr;
il2cpp_class_get_assemblyname_t il2cpp_class_get_assemblyname = nullptr;
il2cpp_property_get_flags_t il2cpp_property_get_flags = nullptr;
il2cpp_field_get_flags_t il2cpp_field_get_flags = nullptr;
il2cpp_field_get_value_t il2cpp_field_get_value = nullptr;
il2cpp_field_static_get_value_t il2cpp_field_static_get_value = nullptr;
il2cpp_method_get_param_count_t il2cpp_method_get_param_count = nullptr;
il2cpp_string_chars_t il2cpp_string_chars = nullptr;
il2cpp_string_length_t il2cpp_string_length = nullptr;
il2cpp_method_is_generic_t il2cpp_method_is_generic = nullptr;
il2cpp_method_is_inflated_t il2cpp_method_is_inflated = nullptr;
il2cpp_object_new_t il2cpp_object_new = nullptr;
il2cpp_property_get_return_type_t il2cpp_property_get_return_type = nullptr;
il2cpp_method_get_class_t il2cpp_method_get_class = nullptr;
il2cpp_domain_get_assemblies_t il2cpp_domain_get_assemblies = nullptr;
il2cpp_assembly_get_image_t il2cpp_assembly_get_image = nullptr;
il2cpp_image_get_name_t il2cpp_image_get_name = nullptr;
il2cpp_image_get_class_count_t il2cpp_image_get_class_count = nullptr;
il2cpp_image_get_class_t il2cpp_image_get_class = nullptr;
il2cpp_class_get_type_t il2cpp_class_get_type = nullptr;
il2cpp_type_get_object_t il2cpp_type_get_object = nullptr;
il2cpp_class_from_system_type_t il2cpp_class_from_system_type = nullptr;
il2cpp_class_get_property_from_name_t il2cpp_class_get_property_from_name = nullptr;
il2cpp_class_get_methods_t il2cpp_class_get_methods = nullptr;
il2cpp_method_get_name_t il2cpp_method_get_name = nullptr;
il2cpp_domain_get_t il2cpp_domain_get = nullptr;
il2cpp_thread_attach_t il2cpp_thread_attach = nullptr;
il2cpp_thread_detach_t il2cpp_thread_detach = nullptr;
il2cpp_class_from_name_t il2cpp_class_from_name = nullptr;
il2cpp_class_get_method_from_name_t il2cpp_class_get_method_from_name = nullptr;
il2cpp_runtime_invoke_t il2cpp_runtime_invoke = nullptr;
il2cpp_runtime_class_init_t il2cpp_runtime_class_init = nullptr;
il2cpp_method_get_param_t il2cpp_method_get_param = nullptr;
il2cpp_class_get_field_from_name_t il2cpp_class_get_field_from_name = nullptr;
il2cpp_class_from_type_t il2cpp_class_from_type = nullptr;
il2cpp_resolve_icall_t il2cpp_resolve_icall = nullptr;
il2cpp_class_is_assignable_from_t il2cpp_class_is_assignable_from = nullptr;
il2cpp_type_get_attrs_t il2cpp_type_get_attrs = nullptr;
il2cpp_property_get_parent_t il2cpp_property_get_parent = nullptr;
il2cpp_class_is_enum_t il2cpp_class_is_enum = nullptr;
il2cpp_property_get_set_method_t il2cpp_property_get_set_method = nullptr;
il2cpp_object_unbox_t il2cpp_object_unbox = nullptr;
il2cpp_class_has_attribute_t il2cpp_class_has_attribute = nullptr;
il2cpp_method_has_attribute_t il2cpp_method_has_attribute = nullptr;
il2cpp_get_corlib_t il2cpp_get_corlib = nullptr;
il2cpp_class_get_nested_types_t il2cpp_class_get_nested_types = nullptr;
il2cpp_class_get_declaring_type_t il2cpp_class_get_declaring_type = nullptr;

void *il2cpp_domain = nullptr;
void *il2cpp_domain_thread = nullptr;
bool is_il2cpp_attached = false;
int current_game_id = 0;

std::unordered_set<int> g_connectedPorts;
std::mutex g_portsMutex;

WSAConnect_t real_WSAConnect = nullptr;
recvfrom_t fprecvfrom = nullptr;

OnResolveFunc onResolveFuncPtr = nullptr;

CaptureCallbackPtr captureCallbackPtr = nullptr;
EventFuncPtr inputEventFuncPtr = nullptr;
VisibilityEventFuncPtr visibilityEventFuncPtr = nullptr;
OnConnectFunctionPtr onConnectFuncPtr = nullptr;

// IDXGIFactory
CreateSwapChainFn oCreateSwapChain = nullptr;
// IDXGIFactory1
CreateSwapChain1Fn oCreateSwapChain1 = nullptr;
// IDXGIFactory2
CreateSwapChainForHwndFn oCreateSwapChainForHwnd = nullptr;

D3D12FrameGrabber g_grabber;

connect_t real_connect = nullptr;
pfnWSASend pSendTarget = nullptr;

std::unordered_set<int> g_sentPorts;
std::mutex g_sentPortsMutex;
char currentMethodName[256];
std::unordered_map<std::string, HookEntry> g_hooks;
Bluz_t org_parseFrom_hook = nullptr;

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

    g_logPath = std::string(exePath) + "capture_log.txt";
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

void WideToUtf8(const wchar_t *w, char *out, int outSize)
{
    WideCharToMultiByte(
        CP_UTF8,
        0,
        w,
        -1,
        out,
        outSize,
        NULL,
        NULL);
}

bool isTrackedPort(int port)
{
    std::lock_guard<std::mutex> lock(g_portsMutex);

    return g_connectedPorts.count(port) != 0;
}

int getRemotePort(SOCKET s)
{
    sockaddr_storage addr{};
    int len = sizeof(addr);

    if (getpeername(s, (sockaddr *)&addr, &len) != 0)
        return -1;

    if (addr.ss_family == AF_INET)
    {
        auto *a = (sockaddr_in *)&addr;
        return ntohs(a->sin_port);
    }
    else if (addr.ss_family == AF_INET6)
    {
        auto *a = (sockaddr_in6 *)&addr;
        return ntohs(a->sin6_port);
    }

    return -1;
}

bool RewriteAddressSafe(
    const sockaddr *in,
    int inLen,
    sockaddr_storage &out,
    int &outLen,
    const char *newIp,
    int newPort)
{
    memset(&out, 0, sizeof(out));
    if (in->sa_family == AF_INET6)
    {
        sockaddr_in6 a6{};
        a6.sin6_family = AF_INET6;
        a6.sin6_port = htons(newPort);

        if (inet_pton(AF_INET6, newIp, &a6.sin6_addr) != 1)
        {
            in_addr a4{};
            if (inet_pton(AF_INET, newIp, &a4) == 1)
            {
                IN6_ADDR v6{};
                memset(&v6, 0, sizeof(v6));

                v6.u.Byte[10] = 0xFF;
                v6.u.Byte[11] = 0xFF;

                memcpy(&v6.u.Byte[12], &a4, 4);

                a6.sin6_addr = v6;
            }
            else
            {
                return false;
            }
        }

        memcpy(&out, &a6, sizeof(a6));
        outLen = sizeof(a6);
        return true;
    }

    if (in->sa_family == AF_INET)
    {
        sockaddr_in a4{};
        a4.sin_family = AF_INET;
        a4.sin_port = htons(newPort);

        if (inet_pton(AF_INET, newIp, &a4.sin_addr) != 1)
            return false;

        memcpy(&out, &a4, sizeof(a4));
        outLen = sizeof(a4);
        return true;
    }

    return false;
}

int WSAAPI hook_send(
    SOCKET s,
    LPWSABUF lpBuffers,
    DWORD dwBufferCount,
    LPDWORD lpNumberOfBytesSent,
    DWORD dwFlags,
    LPWSAOVERLAPPED lpOverlapped,
    LPWSAOVERLAPPED_COMPLETION_ROUTINE lpCompletionRoutine)
{
    int port = getRemotePort(s);
    if (isTrackedPort(port))
    {
        bool seen = true;
        {
            std::lock_guard<std::mutex> lock(g_sentPortsMutex);

            if (!g_sentPorts.count(port))
            {
                g_sentPorts.insert(port);
                seen = false;
            }
        }
        if (!seen)
        {
            DWORD pid = GetCurrentProcessId();

            char packet[128]{};

            snprintf(packet, sizeof(packet), "__ID__%lu\r\n", (unsigned long)pid);

            WSABUF customBuf;
            customBuf.len = (ULONG)strlen(packet);
            customBuf.buf = packet;

            DWORD bytesSent = 0;
            int r = pSendTarget(s, &customBuf, 1, &bytesSent, 0, NULL, NULL);
            log("Packet sent (%d bytes): %s", r, packet);
        }
    }
    return pSendTarget(s, lpBuffers, dwBufferCount, lpNumberOfBytesSent, dwFlags, lpOverlapped, lpCompletionRoutine);
}

int WSAAPI hook_closesocket(SOCKET s)
{
    int port = getRemotePort(s);

    if (port > 0)
    {
        std::lock_guard<std::mutex> lock(g_sentPortsMutex);

        auto it = g_sentPorts.find(port);

        if (it != g_sentPorts.end())
        {
            g_sentPorts.erase(it);

            log("Port %d removed from sent list", port);
        }
    }

    return real_closesocket(s);
}

int WSAAPI hook_GetAddrInfoW(
    PCWSTR node,
    PCWSTR service,
    const ADDRINFOW *hints,
    PADDRINFOW *result)
{
    char host[256]{};

    if (node)
    {
        WideToUtf8(node, host, sizeof(host));

        if (onResolveFuncPtr)
        {
            char newHost[256]{};

            int override = onResolveFuncPtr(
                host,
                newHost,
                sizeof(newHost));

            if (override == 0)
            {
                wchar_t wNewHost[256]{};

                MultiByteToWideChar(
                    CP_UTF8,
                    0,
                    newHost,
                    -1,
                    wNewHost,
                    256);

                log("DNS -> %s | new=%s", host, newHost);

                return real_GetAddrInfoW(
                    wNewHost,
                    service,
                    hints,
                    result);
            }
        }
    }

    return real_GetAddrInfoW(node, service, hints, result);
}

int WSAAPI hook_connect(
    SOCKET s,
    const sockaddr *name,
    int namelen)
{
    char ip[INET_ADDRSTRLEN]{};
    int port = 0;

    sockaddr_storage newAddr{};
    memcpy(&newAddr, name, namelen);

    if (name && name->sa_family == AF_INET)
    {
        auto *addr = (sockaddr_in *)name;

        inet_ntop(AF_INET, &addr->sin_addr, ip, sizeof(ip));
        port = ntohs(addr->sin_port);
    }
    else if (name && name->sa_family == AF_INET6)
    {
        auto *addr = (sockaddr_in6 *)name;

        inet_ntop(AF_INET6, &addr->sin6_addr, ip, sizeof(ip));
        port = ntohs(addr->sin6_port);
    }

    log("connect -> %s:%d", ip, port);

    if (onConnectFuncPtr)
    {
        char newIp[INET_ADDRSTRLEN]{};
        int newPort = 0;
        int newLen = 0;

        bool override = onConnectFuncPtr(
            ip, port,
            newIp, sizeof(newIp),
            &newPort);

        if (override)
        {
            log("OVERRIDE -> %s:%d", newIp, newPort);

            if (current_game_id == 1)
            {
                if (RewriteAddressSafe(
                        name,
                        namelen,
                        newAddr,
                        newLen,
                        newIp,
                        newPort))
                {
                    name = (sockaddr *)&newAddr;
                    namelen = newLen;
                    log("OVERRIDE DONE -> %s:%d", newIp, newPort);
                }
            }
            else
            {
                if (name->sa_family == AF_INET)
                {
                    auto *addr = (sockaddr_in *)&newAddr;

                    inet_pton(AF_INET, newIp, &addr->sin_addr);
                    addr->sin_port = htons(newPort);
                    name = (sockaddr *)&newAddr;
                    log("OVERRIDE DONE -> %s:%d", newIp, newPort);
                }
            }

            {
                std::lock_guard<std::mutex> lock(g_portsMutex);
                g_connectedPorts.insert(newPort);
                log("Port stored: %d", newPort);
            }
        }
    }

    return real_connect(s, name, namelen);
}

bool ReadLocalEnvironment(std::map<std::wstring, std::wstring> &envOut)
{
    LPWCH envBlock = GetEnvironmentStringsW();
    if (!envBlock)
    {
        return false;
    }

    LPWCH p = envBlock;
    while (*p)
    {
        std::wstring pair(p);
        if (!pair.empty())
        {
            size_t pos = pair.find(L'=');
            if (pos != std::wstring::npos)
            {
                envOut[pair.substr(0, pos)] = pair.substr(pos + 1);
            }
        }
        p += pair.length() + 1;
    }

    FreeEnvironmentStringsW(envBlock);
    return true;
}

void onAppReady()
{
    if (captureCallbackPtr != nullptr && captureCallbackPtr != NULL)
    {

        ReadLocalEnvironment(envMap);

        std::wstring block;
        for (auto &kv : envMap)
        {
            block.append(kv.first);
            block.push_back(L'=');
            block.append(kv.second);
            block.push_back(L'\0');
        }

        block.push_back(L'\0');
        captureCallbackPtr(block.c_str(), block.size() * sizeof(wchar_t));
    }
}

LRESULT CALLBACK MyWndProc(HWND hWnd, UINT msg, WPARAM wParam, LPARAM lParam)
{
    if (
        msg == WM_LBUTTONDOWN ||
        msg == WM_KEYDOWN ||
        msg == WM_SYSKEYDOWN ||
        msg == WM_CHAR ||
        msg == WM_SYSCHAR)
    {
        if (inputEventFuncPtr != nullptr && inputEventFuncPtr != NULL)
        {
            inputEventFuncPtr(msg, wParam, lParam);
        }
    }
    return CallWindowProc(g_originalWndProc, hWnd, msg, wParam, lParam);
}

bool D3D12FrameGrabber::Init(IDXGISwapChain *swapchain)
{
    if (!swapchain)
        return false;

    log("grabber init...");

    HRESULT hr_dev = S_OK;
    ID3D12Resource *back = nullptr;

    hr_dev = swapchain->GetBuffer(0, __uuidof(ID3D12Resource), (void **)&back);
    if (FAILED(hr_dev) || !back)
    {
        log("getBuffer failed: 0x%08X", (unsigned)hr_dev);
        SAFE_RELEASE_PTR(back);
        return false;
    }

    ID3D12Device *device = nullptr;
    back->GetDevice(__uuidof(ID3D12Device), (void **)&device);
    if (!device)
    {
        log("back->GetDevice failed");
        SAFE_RELEASE(back);
        return false;
    }

    m_device = device;
    m_swapchain = swapchain;

    D3D12_COMMAND_QUEUE_DESC qdesc = {};
    qdesc.Type = D3D12_COMMAND_LIST_TYPE_DIRECT;
    qdesc.Priority = D3D12_COMMAND_QUEUE_PRIORITY_NORMAL;
    qdesc.Flags = D3D12_COMMAND_QUEUE_FLAG_NONE;
    qdesc.NodeMask = 0;

    HRESULT hr = m_device->CreateCommandQueue(&qdesc, IID_PPV_ARGS(&m_cmdQueue));
    if (FAILED(hr))
    {
        m_cmdQueue = nullptr;
        return false;
    }

    hr = m_device->CreateCommandAllocator(D3D12_COMMAND_LIST_TYPE_DIRECT, IID_PPV_ARGS(&m_cmdAlloc));
    if (FAILED(hr))
    {
        return false;
    }

    hr = m_device->CreateCommandList(0, D3D12_COMMAND_LIST_TYPE_DIRECT, m_cmdAlloc.Get(), nullptr, IID_PPV_ARGS(&m_cmdList));
    if (FAILED(hr))
    {
        return false;
    }

    m_cmdList->Close();

    hr = m_device->CreateFence(0, D3D12_FENCE_FLAG_NONE, IID_PPV_ARGS(&m_fence));
    if (FAILED(hr))
    {
        return false;
    }

    m_fenceEvent = CreateEvent(nullptr, FALSE, FALSE, nullptr);
    if (!m_fenceEvent)
    {
        return false;
    }

    m_fenceValue = 1;
    m_readbackSize = 0;
    m_readback = nullptr;

    return true;
}

void D3D12FrameGrabber::Shutdown()
{
    if (m_fence && m_fenceEvent)
    {
        UINT64 val = ++m_fenceValue;
        if (m_cmdQueue)
            m_cmdQueue->Signal(m_fence.Get(), val);
        if (m_fence->GetCompletedValue() < val)
        {
            m_fence->SetEventOnCompletion(val, m_fenceEvent);
            WaitForSingleObject(m_fenceEvent, 200);
        }
    }

    if (m_fenceEvent)
    {
        CloseHandle(m_fenceEvent);
        m_fenceEvent = nullptr;
    }

    m_readback.Reset();
    m_cmdList.Reset();
    m_cmdAlloc.Reset();
    m_cmdQueue.Reset();
    m_fence.Reset();
    m_device.Reset();
    m_swapchain = nullptr;
}

bool D3D12FrameGrabber::Capture(uint8_t **outBuffer, uint32_t *sizeOut, uint32_t *wOut, uint32_t *hOut, uint32_t *pOut, UINT timeoutMs)
{
    if (!m_device || !m_swapchain || !m_cmdQueue || !m_cmdAlloc || !m_cmdList || !m_fence || !m_fenceEvent)
        return false;

    HRESULT hr = S_OK;
    ID3D12Resource *back = nullptr;

    hr = m_swapchain->GetBuffer(0, __uuidof(ID3D12Resource), (void **)&back);
    if (FAILED(hr) || !back)
    {
        log("Getbuff failed: 0x%08X", (unsigned)hr);
        SAFE_RELEASE_PTR(back);
        return false;
    }

    D3D12_RESOURCE_DESC desc = back->GetDesc();
    UINT32 w = static_cast<UINT32>(desc.Width);
    UINT32 h = static_cast<UINT32>(desc.Height);

    D3D12_RESOURCE_DESC copyDesc = desc;
    copyDesc.Dimension = D3D12_RESOURCE_DIMENSION_TEXTURE2D;

    D3D12_PLACED_SUBRESOURCE_FOOTPRINT footprint = {};
    UINT numRows = 0;
    UINT64 requiredSize = 0;
    UINT64 rowSizeInBytes = 0;
    m_device->GetCopyableFootprints(&copyDesc, 0, 1, 0, &footprint, &numRows, &rowSizeInBytes, &requiredSize);

    if (requiredSize != m_readbackSize || w != m_width || h != m_height)
    {
        D3D12_HEAP_PROPERTIES heapProps = {};
        heapProps.Type = D3D12_HEAP_TYPE_READBACK;
        heapProps.CPUPageProperty = D3D12_CPU_PAGE_PROPERTY_UNKNOWN;
        heapProps.MemoryPoolPreference = D3D12_MEMORY_POOL_UNKNOWN;
        heapProps.CreationNodeMask = 1;
        heapProps.VisibleNodeMask = 1;

        D3D12_RESOURCE_DESC bufferDesc = {};
        bufferDesc.Dimension = D3D12_RESOURCE_DIMENSION_BUFFER;
        bufferDesc.Alignment = 0;
        bufferDesc.Width = requiredSize;
        bufferDesc.Height = 1;
        bufferDesc.DepthOrArraySize = 1;
        bufferDesc.MipLevels = 1;
        bufferDesc.Format = DXGI_FORMAT_UNKNOWN;
        bufferDesc.SampleDesc.Count = 1;
        bufferDesc.Layout = D3D12_TEXTURE_LAYOUT_ROW_MAJOR;
        bufferDesc.Flags = D3D12_RESOURCE_FLAG_NONE;

        m_readback.Reset();
        hr = m_device->CreateCommittedResource(
            &heapProps,
            D3D12_HEAP_FLAG_NONE,
            &bufferDesc,
            D3D12_RESOURCE_STATE_COPY_DEST,
            nullptr,
            IID_PPV_ARGS(&m_readback));

        if (FAILED(hr) || !m_readback)
        {
            m_readbackSize = 0;
            return false;
        }

        m_readbackSize = requiredSize;
        m_footprint = footprint;
        m_numRows = numRows;
        m_rowPitch = static_cast<UINT32>(footprint.Footprint.RowPitch);
        m_width = w;
        m_height = h;
    }
    else
    {
        footprint = m_footprint;
        numRows = m_numRows;
        rowSizeInBytes = m_rowPitch;
    }

    m_cmdAlloc->Reset();
    m_cmdList->Reset(m_cmdAlloc.Get(), nullptr);

    D3D12_RESOURCE_BARRIER barrier = {};
    barrier.Type = D3D12_RESOURCE_BARRIER_TYPE_TRANSITION;
    barrier.Flags = D3D12_RESOURCE_BARRIER_FLAG_NONE;
    barrier.Transition.pResource = back;
    barrier.Transition.Subresource = D3D12_RESOURCE_BARRIER_ALL_SUBRESOURCES;
    barrier.Transition.StateBefore = D3D12_RESOURCE_STATE_PRESENT;
    barrier.Transition.StateAfter = D3D12_RESOURCE_STATE_COPY_SOURCE;
    m_cmdList->ResourceBarrier(1, &barrier);

    D3D12_TEXTURE_COPY_LOCATION srcLoc = {};
    srcLoc.pResource = back;
    srcLoc.Type = D3D12_TEXTURE_COPY_TYPE_SUBRESOURCE_INDEX;
    srcLoc.SubresourceIndex = 0;

    D3D12_TEXTURE_COPY_LOCATION dstLoc = {};
    dstLoc.pResource = m_readback.Get();
    dstLoc.Type = D3D12_TEXTURE_COPY_TYPE_PLACED_FOOTPRINT;
    dstLoc.PlacedFootprint = footprint;

    m_cmdList->CopyTextureRegion(&dstLoc, 0, 0, 0, &srcLoc, nullptr);

    D3D12_RESOURCE_BARRIER barrierEnd = barrier;
    barrierEnd.Transition.StateBefore = D3D12_RESOURCE_STATE_COPY_SOURCE;
    barrierEnd.Transition.StateAfter = D3D12_RESOURCE_STATE_PRESENT;
    m_cmdList->ResourceBarrier(1, &barrierEnd);

    m_cmdList->Close();

    ID3D12CommandList *lists[] = {m_cmdList.Get()};
    m_cmdQueue->ExecuteCommandLists(1, lists);

    UINT64 fenceToWait = ++m_fenceValue;
    hr = m_cmdQueue->Signal(m_fence.Get(), fenceToWait);
    if (FAILED(hr))
        return false;

    if (m_fence->GetCompletedValue() < fenceToWait)
    {
        hr = m_fence->SetEventOnCompletion(fenceToWait, m_fenceEvent);
        if (FAILED(hr))
            return false;
        WaitForSingleObject(m_fenceEvent, timeoutMs);
    }

    uint8_t *mapped = nullptr;
    D3D12_RANGE readRange = {0, static_cast<SIZE_T>(m_readbackSize)};
    hr = m_readback->Map(0, &readRange, reinterpret_cast<void **>(&mapped));
    if (FAILED(hr) || !mapped)
    {
        return false;
    }

    const size_t rowBytesTight = static_cast<size_t>(m_width) * 4;
    const size_t totalSize = rowBytesTight * (size_t)m_height;
    uint8_t *out = (uint8_t *)malloc(totalSize);
    if (!out)
    {
        m_readback->Unmap(0, nullptr);
        return false;
    }

    for (UINT32 y = 0; y < m_height; ++y)
    {
        uint8_t *srcRow = mapped + (size_t)y * m_rowPitch;
        uint8_t *dstRow = out + (size_t)y * rowBytesTight;
        memcpy(dstRow, srcRow, rowBytesTight);
    }

    D3D12_RANGE writtenRange = {0, 0};
    m_readback->Unmap(0, &writtenRange);

    if (outBuffer)
        *outBuffer = out;
    if (sizeOut)
        *sizeOut = (uint32_t)totalSize;
    if (wOut)
        *wOut = m_width;
    if (hOut)
        *hOut = m_height;
    if (pOut)
        *pOut = m_rowPitch;

    return true;
}

typedef HRESULT(WINAPI *PFN_D3D11CreateDevice)(
    IDXGIAdapter *,
    D3D_DRIVER_TYPE,
    HMODULE,
    UINT,
    const D3D_FEATURE_LEVEL *,
    UINT,
    UINT,
    ID3D11Device **,
    D3D_FEATURE_LEVEL *,
    ID3D11DeviceContext **);

typedef HRESULT(WINAPI *PFN_D3D11CreateDeviceAndSwapChain)(
    IDXGIAdapter *,
    D3D_DRIVER_TYPE,
    HMODULE,
    UINT,
    const D3D_FEATURE_LEVEL *,
    UINT,
    UINT,
    const DXGI_SWAP_CHAIN_DESC *,
    IDXGISwapChain **,
    ID3D11Device **,
    D3D_FEATURE_LEVEL *,
    ID3D11DeviceContext **);

PFN_D3D11CreateDevice oD3D11CreateDevice;
PFN_D3D11CreateDeviceAndSwapChain oD3D11CreateDeviceAndSwapChain;

HRESULT WINAPI hkD3D11CreateDevice(
    IDXGIAdapter *pAdapter,
    D3D_DRIVER_TYPE DriverType,
    HMODULE Software,
    UINT Flags,
    const D3D_FEATURE_LEVEL *pFeatureLevels,
    UINT FeatureLevels,
    UINT SDKVersion,
    ID3D11Device **ppDevice,
    D3D_FEATURE_LEVEL *pFeatureLevel,
    ID3D11DeviceContext **ppImmediateContext)
{
    HRESULT hr = oD3D11CreateDevice(
        pAdapter, DriverType, Software, Flags,
        pFeatureLevels, FeatureLevels, SDKVersion,
        ppDevice, pFeatureLevel, ppImmediateContext);

    if (SUCCEEDED(hr))
    {
        if (ppDevice && *ppDevice)
        {
            g_device = *ppDevice;
            log("Device %p\n", *ppDevice);
        }

        if (ppImmediateContext && *ppImmediateContext)
        {
            g_context = *ppImmediateContext;
            log("Context %p\n", *ppImmediateContext);
        }
    }

    return hr;
}

typedef HRESULT(WINAPI *PFN_CreateSwapChainForHwnd)(
    IDXGIFactory2 *,
    ID3D11Device *,
    HWND,
    const DXGI_SWAP_CHAIN_DESC1 *,
    const DXGI_SWAP_CHAIN_FULLSCREEN_DESC *,
    IDXGIOutput *,
    IDXGISwapChain1 **);

HRESULT WINAPI hkCreateSwapChainForHwnd(
    IDXGIFactory2 *factory,
    ID3D11Device *device,
    HWND hwnd,
    DXGI_SWAP_CHAIN_DESC1 *desc,
    DXGI_SWAP_CHAIN_FULLSCREEN_DESC *fsDesc,
    IDXGIOutput *restrictToOutput,
    IDXGISwapChain1 **ppSwapChain)
{
    log("[+] hkCreateSwapChainForHwnd fired");

    HRESULT hr = oCreateSwapChainForHwnd(
        factory, device, hwnd, desc, fsDesc, restrictToOutput, ppSwapChain);

    if (SUCCEEDED(hr) && ppSwapChain && *ppSwapChain)
    {
        g_swapchain = *ppSwapChain;
        g_swapchain->AddRef();
        oHwnd = hwnd;
        g_originalWndProc = (WNDPROC)
            SetWindowLongPtr(oHwnd, GWLP_WNDPROC, (LONG_PTR)MyWndProc);

        onAppReady();

        g_grabber.Init(g_swapchain);

        log("[+] Swapchain captured %p", g_swapchain);
    }

    return hr;
}

static __declspec(noinline) Il2CppObject *SafeInvoke(
    MethodInfo *method,
    Il2CppObject *instance,
    Il2CppObject **exception)
{
    __try
    {
        return il2cpp_runtime_invoke(method, instance, nullptr, exception);
    }
    __except (EXCEPTION_EXECUTE_HANDLER)
    {
        return nullptr;
    }
}

static char *dup_cstr(const std::string &s)
{
    char *out = (char *)malloc(s.size() + 1);
    if (!out)
        return nullptr;
    memcpy(out, s.c_str(), s.size() + 1);
    return out;
}

std::string join_vector(const std::vector<std::string> &vec, const std::string &delimiter)
{
    if (vec.empty())
        return "";

    return std::accumulate(std::next(vec.begin()), vec.end(), vec[0],
                           [&delimiter](const std::string &a, const std::string &b)
                           {
                               return a + delimiter + b;
                           });
}

static std::string escape_json_string(const std::string &input)
{
    std::stringstream ss;
    for (char c : input)
    {
        if (c == '"')
            ss << "\\\"";
        else if (c == '\\')
            ss << "\\\\";
        else if (c == '\n')
            ss << "\\n";
        else if (c == '\r')
            ss << "\\r";
        else if (c == '\t')
            ss << "\\t";
        else
            ss << c;
    }
    return ss.str();
}

static inline bool starts_with(const std::string &s, const char *prefix)
{
    size_t n = strlen(prefix);
    return s.size() >= n && memcmp(s.data(), prefix, n) == 0;
}

static inline std::string trim(std::string s)
{
    size_t b = 0, e = s.size();
    while (b < e && std::isspace((unsigned char)s[b]))
        ++b;
    while (e > b && std::isspace((unsigned char)s[e - 1]))
        --e;
    return s.substr(b, e - b);
}

static std::string strip_backtick_arity(const std::string &s)
{
    size_t p = s.find('`');
    return (p == std::string::npos) ? s : s.substr(0, p);
}

static std::string strip_namespace(const std::string &s)
{
    size_t p = s.rfind('.');
    return (p == std::string::npos) ? s : s.substr(p + 1);
}

static bool split_generic_args(const std::string &s, std::string &base, std::vector<std::string> &args)
{
    size_t lt = s.find('<');
    size_t gt = s.rfind('>');
    if (lt == std::string::npos || gt == std::string::npos || gt < lt)
        return false;

    base = trim(s.substr(0, lt));
    std::string inside = s.substr(lt + 1, gt - lt - 1);

    args.clear();
    int depth = 0;
    size_t start = 0;

    for (size_t i = 0; i < inside.size(); ++i)
    {
        char c = inside[i];
        if (c == '<')
            depth++;
        else if (c == '>')
            depth--;
        else if (c == ',' && depth == 0)
        {
            args.push_back(trim(inside.substr(start, i - start)));
            start = i + 1;
        }
    }

    if (start < inside.size())
        args.push_back(trim(inside.substr(start)));

    return true;
}

static std::string utf16_to_utf8(const uint16_t *utf16_string)
{
    if (!utf16_string)
        return std::string();
    std::wstring_convert<std::codecvt_utf8_utf16<char16_t>, char16_t> convert;
    return convert.to_bytes(reinterpret_cast<const char16_t *>(utf16_string));
}

static std::string normalize_scalar(const std::string &s)
{
    if (s == "System.Boolean" || s == "bool")
        return "bool";
    if (s == "System.Byte" || s == "byte")
        return "byte";
    if (s == "System.SByte" || s == "sbyte")
        return "sbyte";
    if (s == "System.Int16" || s == "short")
        return "int16";
    if (s == "System.UInt16" || s == "ushort")
        return "uint16";
    if (s == "System.Int32" || s == "int")
        return "int32";
    if (s == "System.UInt32" || s == "uint")
        return "uint32";
    if (s == "System.Int64" || s == "long")
        return "int64";
    if (s == "System.UInt64" || s == "ulong")
        return "uint64";
    if (s == "System.Single" || s == "float")
        return "float";
    if (s == "System.Double" || s == "double")
        return "double";
    if (s == "System.String" || s == "string")
        return "string";
    if (s == "Google.Protobuf.ByteString")
        return "bytes";
    return s;
}

static bool is_well_known_protobuf_type(const std::string &typeName)
{
    const std::string s = strip_backtick_arity(typeName);
    return s == "Google.Protobuf.WellKnownTypes.Any" ||
           s == "Google.Protobuf.WellKnownTypes.Api" ||
           s == "Google.Protobuf.WellKnownTypes.BoolValue" ||
           s == "Google.Protobuf.WellKnownTypes.BytesValue" ||
           s == "Google.Protobuf.WellKnownTypes.DoubleValue" ||
           s == "Google.Protobuf.WellKnownTypes.Duration" ||
           s == "Google.Protobuf.WellKnownTypes.Empty" ||
           s == "Google.Protobuf.WellKnownTypes.Enum" ||
           s == "Google.Protobuf.WellKnownTypes.EnumValue" ||
           s == "Google.Protobuf.WellKnownTypes.Field" ||
           s == "Google.Protobuf.WellKnownTypes.FieldMask" ||
           s == "Google.Protobuf.WellKnownTypes.FloatValue" ||
           s == "Google.Protobuf.WellKnownTypes.Int32Value" ||
           s == "Google.Protobuf.WellKnownTypes.Int64Value" ||
           s == "Google.Protobuf.WellKnownTypes.ListValue" ||
           s == "Google.Protobuf.WellKnownTypes.NullValue" ||
           s == "Google.Protobuf.WellKnownTypes.StringValue" ||
           s == "Google.Protobuf.WellKnownTypes.Struct" ||
           s == "Google.Protobuf.WellKnownTypes.Type" ||
           s == "Google.Protobuf.WellKnownTypes.UInt32Value" ||
           s == "Google.Protobuf.WellKnownTypes.UInt64Value" ||
           s == "Google.Protobuf.WellKnownTypes.Value" ||
           s == "Google.Protobuf.WellKnownTypes.Timestamp" ||
           s == "Google.Protobuf.WellKnownTypes.SourceContext";
}

static bool is_nestable_type_name(const std::string &typeName)
{
    std::string s = strip_backtick_arity(typeName);
    if (s == "Google.Protobuf.Collections.RepeatedField" ||
        s == "Google.Protobuf.Collections.MapField")
        return true;
    return true;
}

static std::string canonical_type_name(const std::string &raw, bool inside_generic_arg = false)
{
    std::string s = trim(raw);
    if (s.empty())
        return {};

    if (s == "bool" || s == "Boolean" || s == "System.Boolean")
        return "bool";
    if (s == "byte" || s == "Byte" || s == "System.Byte")
        return "int32"; // proto3 doesn't have 'byte', using int32
    if (s == "sbyte" || s == "SByte" || s == "System.SByte")
        return "int32";
    if (s == "short" || s == "Int16" || s == "System.Int16")
        return "int32";
    if (s == "ushort" || s == "UInt16" || s == "System.UInt16")
        return "uint32";
    if (s == "int" || s == "Int32" || s == "System.Int32")
        return "int32";
    if (s == "uint" || s == "UInt32" || s == "System.UInt32")
        return "uint32";
    if (s == "long" || s == "Int64" || s == "System.Int64")
        return "int64";
    if (s == "ulong" || s == "UInt64" || s == "System.UInt64")
        return "uint64";
    if (s == "float" || s == "Single" || s == "System.Single")
        return "float";
    if (s == "double" || s == "Double" || s == "System.Double")
        return "double";
    if (s == "string" || s == "String" || s == "System.String")
        return "string";
    if (s == "Google.Protobuf.ByteString" || s == "ByteString" || s == "System.Byte[]")
        return "bytes";

    if (s == "System.Object" || s == "object" || s == "Object")
        return "string";

    std::string base;
    std::vector<std::string> args;
    if (split_generic_args(s, base, args))
    {
        std::string baseNoArity = strip_backtick_arity(trim(base));
        std::string baseSimple = strip_namespace(baseNoArity);

        if (baseSimple == "RepeatedField" && args.size() >= 1)
        {
            return "repeated " + canonical_type_name(args[0], true);
        }

        if (baseSimple == "MapField" && args.size() >= 2)
        {
            std::string out = "map<";
            out += canonical_type_name(args[0], true);
            out += ", ";
            out += canonical_type_name(args[1], true);
            out += ">";
            return out;
        }

        std::string renderedBase = strip_namespace(baseNoArity);
        std::string out = renderedBase + "<";
        for (size_t i = 0; i < args.size(); ++i)
        {
            if (i)
                out += ", ";
            out += canonical_type_name(args[i], true);
        }
        out += ">";
        return out;
    }

    std::string noArity = strip_backtick_arity(s);
    if (starts_with(noArity, "Google.Protobuf.") || starts_with(noArity, "System."))
    {
        return strip_namespace(noArity);
    }
    return strip_namespace(noArity);
}

static std::string process_single_type(std::string type)
{
    type.erase(0, type.find_first_not_of(" \t\n\r"));
    type.erase(type.find_last_not_of(" \t\n\r") + 1);

    if (type == "string" || type == "int32" || type == "int64" ||
        type == "uint32" || type == "uint64" || type == "bool" ||
        type == "float" || type == "double" || type == "bytes" ||
        type.find("System.") == 0)
    {
        return "";
    }

    static const std::unordered_map<std::string, std::string> internalImports = {
        {"Any", "google/protobuf/any.proto"},
        {"Timestamp", "google/protobuf/timestamp.proto"},
        {"Duration", "google/protobuf/duration.proto"},
        {"Struct", "google/protobuf/struct.proto"},
        {"Wrapper", "google/protobuf/wrappers.proto"}};

    if (internalImports.count(type))
        return internalImports.at(type);

    size_t lastDot = type.find_last_of('.');
    if (lastDot != std::string::npos)
    {
        return type.substr(lastDot + 1) + ".proto";
    }

    return type.empty() ? "" : type + ".proto";
}

static std::vector<std::string> build_imports_for_type(const std::string &rawTypeName)
{
    std::vector<std::string> imports;

    if (rawTypeName.find("map<") == 0)
    {
        size_t start = rawTypeName.find('<');
        size_t end = rawTypeName.find_last_of('>');
        if (start != std::string::npos && end > start)
        {
            std::string content = rawTypeName.substr(start + 1, end - start - 1);
            size_t comma = content.find(',');
            if (comma != std::string::npos)
            {
                std::string keyPart = content.substr(0, comma);
                std::string valPart = content.substr(comma + 1);
                keyPart.erase(0, keyPart.find_first_not_of(" "));
                keyPart.erase(keyPart.find_last_not_of(" ") + 1);
                valPart.erase(0, valPart.find_first_not_of(" "));
                valPart.erase(valPart.find_last_not_of(" ") + 1);

                std::string keyImp = process_single_type(keyPart);
                std::string valImp = process_single_type(valPart);

                if (!keyImp.empty())
                    imports.push_back(keyImp);
                if (!valImp.empty())
                    imports.push_back(valImp);
            }
        }
    }
    else if (rawTypeName.find("repeated ") == 0)
    {
        std::string innerType = rawTypeName.substr(9);
        std::string imp = process_single_type(innerType);
        if (!imp.empty())
            imports.push_back(imp);
    }
    else
    {
        std::string imp = process_single_type(rawTypeName);
        if (!imp.empty())
            imports.push_back(imp);
    }

    return imports;
}

static inline uint8_t *GetArrayData(Il2CppObject *arrayObj, uint32_t &len)
{
    if (!arrayObj)
        return nullptr;

    uint8_t *base = (uint8_t *)arrayObj;

#if INTPTR_MAX == INT64_MAX
    len = *(uint32_t *)(base + 0x18);
    return base + 0x20;
#else
    len = *(uint32_t *)(base + 0x0C);
    return base + 0x10;
#endif
}

PropertyInfo **il2cpp_class_get_properties_with_flags(
    Il2CppClass *klass,
    uint32_t includeMask,
    uint32_t excludeMask,
    size_t *outCount)
{
    if (!klass || !outCount)
        return nullptr;

    *outCount = 0;

    void *iter = nullptr;
    PropertyInfo *prop = nullptr;

    std::vector<PropertyInfo *> temp;

    while ((prop = il2cpp_class_get_properties(klass, &iter)))
    {
        Il2CppClass *parent = il2cpp_property_get_parent(prop);
        if (parent != klass)
            continue;

        MethodInfo *getter = il2cpp_property_get_get_method(prop);
        if (!getter)
            continue;

        uint32_t flags = il2cpp_method_get_flags(getter, nullptr);

        if ((flags & includeMask) != includeMask)
            continue;

        if (flags & excludeMask)
            continue;

        temp.push_back((PropertyInfo *)prop);
    }

    if (temp.empty())
        return nullptr;

    PropertyInfo **result =
        (PropertyInfo **)malloc(sizeof(PropertyInfo *) * temp.size());

    memcpy(result, temp.data(), sizeof(PropertyInfo *) * temp.size());

    *outCount = temp.size();
    return result;
}

FieldInfo **il2cpp_class_get_fields_with_flags(
    Il2CppClass *klass,
    uint32_t required_mask,
    size_t *outCount)
{
    if (!klass || !outCount)
        return nullptr;

    *outCount = 0;

    void *iter = nullptr;
    FieldInfo *field = nullptr;

    std::vector<FieldInfo *> temp;

    while ((field = il2cpp_class_get_fields(klass, &iter)))
    {
        uint32_t flags = il2cpp_field_get_flags(field);
        if ((flags & required_mask) != required_mask)
            continue;

        temp.push_back(field);
    }

    if (temp.empty())
        return nullptr;

    FieldInfo **result = (FieldInfo **)malloc(sizeof(FieldInfo *) * temp.size());

    memcpy(result, temp.data(), sizeof(FieldInfo *) * temp.size());

    *outCount = temp.size();
    return result;
}

FieldInfo *il2cpp_get_field(Il2CppObject *obj, const char *name)
{
    Il2CppClass *klass = il2cpp_object_get_class(obj);
    FieldInfo *field = il2cpp_class_get_field_from_name(klass, name);
    if (!field)
    {
        log("[getFieldObj] no field named '%s'", name);
        return nullptr;
    }
    return field;
}

Il2CppObject *il2cpp_get_field_value(Il2CppObject *obj, const char *name)
{
    Il2CppClass *klass = il2cpp_object_get_class(obj);
    FieldInfo *field = il2cpp_class_get_field_from_name(klass, name);
    if (!field)
    {
        log("[getFieldObj] no field named '%s'", name);
        return nullptr;
    }
    void *value = nullptr;
    il2cpp_field_get_value(obj, field, &value);
    return (Il2CppObject *)value;
}

void dumpCodedInputStream(Il2CppObject *cis)
{
    if (!cis)
        return;

    uint8_t *base = (uint8_t *)cis;

    Il2CppObject *bufferObj = *(Il2CppObject **)(base + 0x18);
    ParserInternalStateView *st = (ParserInternalStateView *)(base + 0x28);

    if (!bufferObj)
    {
        log("[CIS] no buffer");
        return;
    }

    if (!st)
    {
        log("[CIS] no internal state");
        return;
    }

    uint32_t arrLen = 0;
    uint8_t *bytes = GetArrayData(bufferObj, arrLen);

    if (!bytes || arrLen == 0)
    {
        log("[CIS] empty buffer array");
        return;
    }

    int pos = st->bufferPos;
    int size = st->bufferSize;

    if (size <= 0 || size > (int)arrLen)
        size = (int)arrLen;

    if (pos < 0)
        pos = 0;
    if (pos > size)
        pos = size;

    log("[CIS] arrayLen=%u bufferPos=%d bufferSize=%d remaining=%d",
        arrLen, pos, size, size - pos);

    std::string out;
    out.reserve((size - pos) * 2);

    for (int i = pos; i < size; i++)
    {
        char buf[3];
        snprintf(buf, sizeof(buf), "%02X", bytes[i]);
        out += buf;
    }

    log("%s", out.c_str());
}

void dumpObject(const char *tag, Il2CppObject *self)
{
    Il2CppClass *klass = il2cpp_object_get_class(self);
    const char *name = il2cpp_class_get_name(klass);
    PropertyInfo *prop = nullptr;
    void *iter = nullptr;

    while ((prop = il2cpp_class_get_properties(klass, &iter)))
    {
        MethodInfo *getter = il2cpp_property_get_get_method(prop);
        uint32_t flags = il2cpp_property_get_flags(prop);
        bool isStatic = (flags & METHOD_ATTRIBUTE_STATIC) != 0;
        const char *fieldName = nullptr;
        const char *typeName = nullptr;

        fieldName = il2cpp_property_get_name(prop);

        if (!getter)
        {
            continue;
        }

        Il2CppType *fieldType = il2cpp_method_get_return_type(getter);

        if (!fieldType)
        {
            continue;
        }

        typeName = il2cpp_type_get_name(fieldType);

        Il2CppObject *value = nullptr;
        Il2CppObject *exc = nullptr;

        if (isStatic)
        {
            value = il2cpp_runtime_invoke(getter, nullptr, nullptr, &exc);
        }
        else
        {
            value = il2cpp_runtime_invoke(getter, self, nullptr, &exc);
        }

        log("[il2cpp][DUMP][%s][%s] property  %s.%s %s = %p", tag, name, fieldName, typeName, isStatic ? "static" : "", value);
    }

    PropertyInfo *field = nullptr;
    void *iterField = nullptr;

    while ((field = il2cpp_class_get_fields(klass, &iterField)))
    {
        Il2CppType *fieldType = il2cpp_field_get_type(field);
        const char *fieldName = nullptr;
        const char *typeName = nullptr;

        if (!fieldType)
            continue;

        typeName = il2cpp_type_get_name(fieldType);

        if (!typeName)
            continue;

        fieldName = il2cpp_field_get_name(field);

        if (!fieldName)
        {
            continue;
        }

        uint32_t flags = il2cpp_field_get_flags(field);
        bool isStatic = (flags & FIELD_ATTRIBUTE_STATIC) != 0;

        void *value = nullptr;

        if (isStatic)
        {
            il2cpp_field_static_get_value(field, &value);
        }
        else
        {
            il2cpp_field_get_value(self, field, &value);
        }

        log("[il2cpp][DUMP][%s][%s] field  %s.%s %s = %p", tag, name, fieldName, typeName, isStatic ? "static" : "", value);
    }
}

void cppHookedShared(const char *methodName, Il2CppObject *self, Il2CppObject *result)
{
    log("[il2cpp][HOOK] starting dump...");

    Il2CppClass *selfklass = il2cpp_object_get_class(self);
    const char *selfname = il2cpp_class_get_name(selfklass);
    const char *selfns = il2cpp_class_get_namespace(selfklass);

    log("[il2cpp][HOOK][%s.%s.%s()] called (%p)", selfns, selfname, methodName, self);

    if (strncmp(methodName, currentMethodName, strlen(currentMethodName)) != 0)
    {
        log("[il2cpp][HOOK][%s.%s.%s()] wrong namespace '%s'", selfns, selfname, methodName, currentMethodName);
        return;
    }

    dumpObject("self", self);

    if (result)
    {
        Il2CppClass *klass = il2cpp_object_get_class(result);
        if (klass)
        {
            const char *returnClassName = il2cpp_class_get_name(klass);

            if (!returnClassName)
                return;

            log("[il2cpp][HOOK][%s.%s.%s()] hook returned", selfns, selfname, methodName);

            if (strstr(returnClassName, "CodedInputStream"))
            {
                log("[il2cpp][HOOK][%s.%s.%s()] dumping CodedInputStream : ", selfns, selfname, methodName);
                dumpCodedInputStream(result);
                return;
            }

            dumpObject("result", result);
        }
    }
}

Il2CppObject *parseFrom_hook(Il2CppObject *self, Il2CppObject *arg)
{
    dumpCodedInputStream(arg);

    Il2CppObject *result = org_parseFrom_hook(self, arg);

    const char *resultClassName = "void";

    if (result)
    {
        Il2CppClass *resultClass = il2cpp_object_get_class(result);
        resultClassName = il2cpp_class_get_name(resultClass);

        dumpObject(resultClassName, result);
    }
    return result;
}

Il2CppObject *Hooked_Bluz(Il2CppObject *self, Il2CppObject *arg)
{
    std::string keyStr;

    Il2CppClass *paramType = il2cpp_object_get_class(arg);
    const char *typeName = il2cpp_class_get_name(paramType);
    keyStr += typeName;

    log("[il2cpp][HOOK] called (%p)(1)", self);

    auto it = g_hooks.find(keyStr);
    if (it == g_hooks.end())
    {
        const char *str = keyStr.c_str();
        log("[il2cpp][HOOK] could not find target original function ptr using key '%s' (%p)(1)", str, self);
        return nullptr;
    }

    cppHookedShared(it->second.name, self, arg);

    Bluz_t original = (Bluz_t)it->second.original;

    Il2CppObject *result = original(self, arg);

    if (!self)
        return result;

    return result;
}

Il2CppObject *Hooked_Paramterless_Bluz(Il2CppObject *self)
{
    log("[il2cpp][HOOK] called (%p)(0)", self);

    std::string keyStr;

    auto it = g_hooks.find(keyStr);
    if (it == g_hooks.end())
    {
        const char *str = keyStr.c_str();
        log("[il2cpp][HOOK] could not find target original function ptr using key '%s' (%p)(0)", str, self);
        return nullptr;
    }

    using Fn = Il2CppObject *(*)(Il2CppObject *);
    Fn original = (Fn)it->second.original;

    Il2CppObject *result = original(self);

    if (!self)
        return result;

    cppHookedShared(it->second.name, self, result);
    return result;
}

Il2CppObject *Hooked_Bluz_Two(Il2CppObject *self, Il2CppObject *arg, Il2CppObject *arg2)
{
    log("[il2cpp][HOOK] called (%p)(2)", self);

    std::string keyStr;

    const char *t1 = il2cpp_class_get_name(il2cpp_object_get_class(arg));
    const char *t2 = il2cpp_class_get_name(il2cpp_object_get_class(arg2));

    if (t1)
        keyStr += t1;
    if (t2)
    {
        if (!keyStr.empty())
            keyStr += "_";
        keyStr += t2;
    }

    auto it = g_hooks.find(keyStr);
    if (it == g_hooks.end())
    {
        const char *str = keyStr.c_str();
        log("[il2cpp][HOOK] could not find target original function ptr using key '%s' (%p)(2)", str, self);
        return nullptr;
    }

    using Fn = Il2CppObject *(*)(Il2CppObject *, Il2CppObject *, Il2CppObject *);
    Fn original = (Fn)it->second.original;

    Il2CppObject *result = original(self, arg, arg2);

    if (!self)
        return result;

    cppHookedShared(it->second.name, self, result);
    return result;
}

Il2CppObject *Hooked_Bluz_Three(Il2CppObject *self, Il2CppObject *arg, Il2CppObject *arg2, Il2CppObject *arg3)
{
    log("[il2cpp][HOOK] called (%p)(3)", self);

    std::string keyStr;

    const char *t1 = il2cpp_class_get_name(il2cpp_object_get_class(arg));
    const char *t2 = il2cpp_class_get_name(il2cpp_object_get_class(arg2));
    const char *t3 = il2cpp_class_get_name(il2cpp_object_get_class(arg3));

    if (t1)
        keyStr += t1;
    if (t2)
    {
        if (!keyStr.empty())
            keyStr += "_";
        keyStr += t2;
    }
    if (t3)
    {
        if (!keyStr.empty())
            keyStr += "_";
        keyStr += t3;
    }

    auto it = g_hooks.find(keyStr);
    if (it == g_hooks.end())
    {
        const char *str = keyStr.c_str();
        log("[il2cpp][HOOK] could not find target original function ptr using key '%s' (%p)(3)", str, self);
        return nullptr;
    }

    using Fn = Il2CppObject *(*)(Il2CppObject *, Il2CppObject *, Il2CppObject *, Il2CppObject *);
    Fn original = (Fn)it->second.original;

    Il2CppObject *result = original(self, arg, arg2, arg3);

    if (!self)
        return result;

    cppHookedShared(it->second.name, self, result);
    return result;
}

Il2CppObject *Hooked_Bluz_Four(Il2CppObject *self, Il2CppObject *arg, Il2CppObject *arg2, Il2CppObject *arg3, Il2CppObject *arg4)
{
    log("[il2cpp][HOOK] called (%p)(4)", self);

    std::string keyStr;

    const char *types[] = {
        il2cpp_class_get_name(il2cpp_object_get_class(arg)),
        il2cpp_class_get_name(il2cpp_object_get_class(arg2)),
        il2cpp_class_get_name(il2cpp_object_get_class(arg3)),
        il2cpp_class_get_name(il2cpp_object_get_class(arg4))};

    for (int i = 0; i < 4; i++)
    {
        if (!types[i])
            continue;
        if (!keyStr.empty())
            keyStr += "_";
        keyStr += types[i];
    }

    auto it = g_hooks.find(keyStr);
    if (it == g_hooks.end())
    {
        const char *str = keyStr.c_str();
        log("[il2cpp][HOOK] could not find target original function ptr using key '%s' (%p)(4)", str, self);
        return nullptr;
    }

    using Fn = Il2CppObject *(*)(Il2CppObject *, Il2CppObject *, Il2CppObject *, Il2CppObject *, Il2CppObject *);
    Fn original = (Fn)it->second.original;

    Il2CppObject *result = original(self, arg, arg2, arg3, arg4);

    if (!self)
        return result;

    cppHookedShared(it->second.name, self, result);
    return result;
}

Il2CppObject *Hooked_Bluz_Five(Il2CppObject *self, Il2CppObject *arg, Il2CppObject *arg2, Il2CppObject *arg3, Il2CppObject *arg4, Il2CppObject *arg5)
{
    log("[il2cpp][HOOK] called (%p)(5)", self);

    std::string keyStr;

    const char *types[] = {
        il2cpp_class_get_name(il2cpp_object_get_class(arg)),
        il2cpp_class_get_name(il2cpp_object_get_class(arg2)),
        il2cpp_class_get_name(il2cpp_object_get_class(arg3)),
        il2cpp_class_get_name(il2cpp_object_get_class(arg4)),
        il2cpp_class_get_name(il2cpp_object_get_class(arg5))};

    for (int i = 0; i < 5; i++)
    {
        if (!types[i])
            continue;
        if (!keyStr.empty())
            keyStr += "_";
        keyStr += types[i];
    }

    auto it = g_hooks.find(keyStr);
    if (it == g_hooks.end())
    {
        const char *str = keyStr.c_str();
        log("[il2cpp][HOOK] could not find target original function ptr using key '%s' (%p)(5)", str, self);
        return nullptr;
    }

    using Fn = Il2CppObject *(*)(Il2CppObject *, Il2CppObject *, Il2CppObject *, Il2CppObject *, Il2CppObject *, Il2CppObject *);
    Fn original = (Fn)it->second.original;

    Il2CppObject *result = original(self, arg, arg2, arg3, arg4, arg5);

    if (!self)
        return result;

    cppHookedShared(it->second.name, self, result);
    return result;
}

void initializeIl2cppExports(HMODULE &gameAssembly)
{
    il2cpp_domain_get = (il2cpp_domain_get_t)GetProcAddress(gameAssembly, "il2cpp_domain_get");
    il2cpp_thread_attach = (il2cpp_thread_attach_t)GetProcAddress(gameAssembly, "il2cpp_thread_attach");
    il2cpp_thread_detach = (il2cpp_thread_detach_t)GetProcAddress(gameAssembly, "il2cpp_thread_detach");
    il2cpp_class_from_name = (il2cpp_class_from_name_t)GetProcAddress(gameAssembly, "il2cpp_class_from_name");
    il2cpp_class_get_method_from_name = (il2cpp_class_get_method_from_name_t)GetProcAddress(gameAssembly, "il2cpp_class_get_method_from_name");
    il2cpp_runtime_invoke = (il2cpp_runtime_invoke_t)GetProcAddress(gameAssembly, "il2cpp_runtime_invoke");
    il2cpp_runtime_class_init = (il2cpp_runtime_class_init_t)GetProcAddress(gameAssembly, "il2cpp_runtime_class_init");
    il2cpp_method_get_param = (il2cpp_method_get_param_t)GetProcAddress(gameAssembly, "il2cpp_method_get_param");
    il2cpp_class_get_field_from_name = (il2cpp_class_get_field_from_name_t)GetProcAddress(gameAssembly, "il2cpp_class_get_field_from_name");
    il2cpp_class_get_name = (il2cpp_class_get_name_t)GetProcAddress(gameAssembly, "il2cpp_class_get_name");
    il2cpp_class_get_namespace = (il2cpp_class_get_namespace_t)GetProcAddress(gameAssembly, "il2cpp_class_get_namespace");
    il2cpp_class_get_assemblyname = (il2cpp_class_get_assemblyname_t)GetProcAddress(gameAssembly, "il2cpp_class_get_assemblyname");
    il2cpp_domain_get_assemblies = (il2cpp_domain_get_assemblies_t)GetProcAddress(gameAssembly, "il2cpp_domain_get_assemblies");
    il2cpp_assembly_get_image = (il2cpp_assembly_get_image_t)GetProcAddress(gameAssembly, "il2cpp_assembly_get_image");
    il2cpp_image_get_name = (il2cpp_image_get_name_t)GetProcAddress(gameAssembly, "il2cpp_image_get_name");
    il2cpp_image_get_class_count = (il2cpp_image_get_class_count_t)GetProcAddress(gameAssembly, "il2cpp_image_get_class_count");
    il2cpp_image_get_class = (il2cpp_image_get_class_t)GetProcAddress(gameAssembly, "il2cpp_image_get_class");
    il2cpp_class_get_type = (il2cpp_class_get_type_t)GetProcAddress(gameAssembly, "il2cpp_class_get_type");
    il2cpp_type_get_object = (il2cpp_type_get_object_t)GetProcAddress(gameAssembly, "il2cpp_type_get_object");
    il2cpp_class_from_system_type = (il2cpp_class_from_system_type_t)GetProcAddress(gameAssembly, "il2cpp_class_from_system_type");
    il2cpp_class_get_property_from_name = (il2cpp_class_get_property_from_name_t)GetProcAddress(gameAssembly, "il2cpp_class_get_property_from_name");
    il2cpp_class_get_methods = (il2cpp_class_get_methods_t)GetProcAddress(gameAssembly, "il2cpp_class_get_methods");
    il2cpp_method_get_name = (il2cpp_method_get_name_t)GetProcAddress(gameAssembly, "il2cpp_method_get_name");
    il2cpp_method_get_return_type = (il2cpp_method_get_return_type_t)GetProcAddress(gameAssembly, "il2cpp_method_get_return_type");
    il2cpp_object_get_class = (il2cpp_object_get_class_t)GetProcAddress(gameAssembly, "il2cpp_object_get_class");
    il2cpp_type_get_name = (il2cpp_type_get_name_t)GetProcAddress(gameAssembly, "il2cpp_type_get_name");
    il2cpp_class_get_fields = (il2cpp_class_get_fields_t)GetProcAddress(gameAssembly, "il2cpp_class_get_fields");
    il2cpp_class_get_properties = (il2cpp_class_get_properties_t)GetProcAddress(gameAssembly, "il2cpp_class_get_properties");
    il2cpp_property_get_get_method = (il2cpp_property_get_get_method_t)GetProcAddress(gameAssembly, "il2cpp_property_get_get_method");
    il2cpp_method_get_class = (il2cpp_method_get_class_t)GetProcAddress(gameAssembly, "il2cpp_method_get_class");
    il2cpp_method_get_flags = (il2cpp_method_get_flags_t)GetProcAddress(gameAssembly, "il2cpp_method_get_flags");
    il2cpp_class_get_flags = (il2cpp_class_get_flags_t)GetProcAddress(gameAssembly, "il2cpp_class_get_flags");
    il2cpp_property_get_name = (il2cpp_property_get_name_t)GetProcAddress(gameAssembly, "il2cpp_property_get_name");
    il2cpp_field_get_flags = (il2cpp_field_get_flags_t)GetProcAddress(gameAssembly, "il2cpp_field_get_flags");
    il2cpp_field_get_name = (il2cpp_field_get_name_t)GetProcAddress(gameAssembly, "il2cpp_field_get_name");
    il2cpp_class_get_methods = (il2cpp_class_get_methods_t)GetProcAddress(gameAssembly, "il2cpp_class_get_methods");
    il2cpp_class_from_type = (il2cpp_class_from_type_t)GetProcAddress(gameAssembly, "il2cpp_class_from_type");
    il2cpp_property_get_flags = (il2cpp_property_get_flags_t)GetProcAddress(gameAssembly, "il2cpp_property_get_flags");
    il2cpp_field_get_type = (il2cpp_field_get_type_t)GetProcAddress(gameAssembly, "il2cpp_field_get_type");
    il2cpp_field_static_get_value = (il2cpp_field_static_get_value_t)GetProcAddress(gameAssembly, "il2cpp_field_static_get_value");
    il2cpp_method_get_param_count = (il2cpp_method_get_param_count_t)GetProcAddress(gameAssembly, "il2cpp_method_get_param_count");
    il2cpp_string_chars = (il2cpp_string_chars_t)GetProcAddress(gameAssembly, "il2cpp_string_chars");
    il2cpp_string_length = (il2cpp_string_length_t)GetProcAddress(gameAssembly, "il2cpp_string_length");
    il2cpp_method_is_generic = (il2cpp_method_is_generic_t)GetProcAddress(gameAssembly, "il2cpp_method_is_generic");
    il2cpp_method_is_inflated = (il2cpp_method_is_inflated_t)GetProcAddress(gameAssembly, "il2cpp_method_is_inflated");
    il2cpp_object_new = (il2cpp_object_new_t)GetProcAddress(gameAssembly, "il2cpp_object_new");
    il2cpp_property_get_return_type = (il2cpp_property_get_return_type_t)GetProcAddress(gameAssembly, "il2cpp_property_get_return_type");
    il2cpp_field_get_value = (il2cpp_field_get_value_t)GetProcAddress(gameAssembly, "il2cpp_field_get_value");
    il2cpp_resolve_icall = (il2cpp_resolve_icall_t)GetProcAddress(gameAssembly, "il2cpp_resolve_icall");
    il2cpp_class_is_assignable_from = (il2cpp_class_is_assignable_from_t)GetProcAddress(gameAssembly, "il2cpp_class_is_assignable_from");
    il2cpp_type_get_attrs = (il2cpp_type_get_attrs_t)GetProcAddress(gameAssembly, "il2cpp_type_get_attrs");
    il2cpp_property_get_parent = (il2cpp_property_get_parent_t)GetProcAddress(gameAssembly, "il2cpp_property_get_parent");
    il2cpp_class_is_enum = (il2cpp_class_is_enum_t)GetProcAddress(gameAssembly, "il2cpp_class_is_enum");
    il2cpp_property_get_set_method = (il2cpp_property_get_set_method_t)GetProcAddress(gameAssembly, "il2cpp_property_get_set_method");
    il2cpp_object_unbox = (il2cpp_object_unbox_t)GetProcAddress(gameAssembly, "il2cpp_object_unbox");
    il2cpp_class_has_attribute = (il2cpp_class_has_attribute_t)GetProcAddress(gameAssembly, "il2cpp_class_has_attribute");
    il2cpp_method_has_attribute = (il2cpp_method_has_attribute_t)GetProcAddress(gameAssembly, "il2cpp_method_has_attribute");
    il2cpp_get_corlib = (il2cpp_get_corlib_t)GetProcAddress(gameAssembly, "il2cpp_get_corlib");
    il2cpp_class_get_nested_types = (il2cpp_class_get_nested_types_t)GetProcAddress(gameAssembly, "il2cpp_class_get_nested_types");
    il2cpp_class_get_declaring_type = (il2cpp_class_get_declaring_type_t)GetProcAddress(gameAssembly, "il2cpp_class_get_declaring_type");
}

extern "C" __declspec(dllexport) const char *il2cpp_get_unity_version()
{
    void *il2cpp_get_version = il2cpp_resolve_icall("UnityEngine.Application::get_unityVersion");
    if (!il2cpp_get_version)
    {
        log("[il2cpp] could not find in call func for get_unityVersion");
        return nullptr;
    }

    typedef Il2CppString *(*get_version_t)();
    get_version_t fn = (get_version_t)il2cpp_get_version;

    Il2CppString *str = fn();
    if (!str)
    {
        log("[il2cpp] get_version returned null");
        return nullptr;
    }

    Il2CppChar *version = il2cpp_string_chars(str);
    if (!version)
    {
        log("[il2cpp] version to chars failed");
        return nullptr;
    }

    int len = il2cpp_string_length(str);

    std::u16string u16(reinterpret_cast<char16_t *>(version),
                       reinterpret_cast<char16_t *>(version) + len);

    std::wstring_convert<std::codecvt_utf8_utf16<char16_t>, char16_t> conv;
    std::string utf8 = conv.to_bytes(u16);

    char *out = (char *)malloc(utf8.size() + 1);
    if (!out)
    {
        log("[il2cpp] conversion failed.");
        return nullptr;
    }

    memcpy(out, utf8.c_str(), utf8.size() + 1);
    return out;
}

int il2cpp_domain_attach()
{
    if (!is_il2cpp_attached || !il2cpp_domain)
    {
        HMODULE gameAssembly = GetModuleHandleA("GameAssembly.dll");

        if (!gameAssembly)
        {
            return 1;
        }

        initializeIl2cppExports(gameAssembly);

        if (!il2cpp_domain_get || !il2cpp_thread_attach)
        {
            log("[il2cpp] exports not found (likely stripped)");
            return 2;
        }

        il2cpp_domain = il2cpp_domain_get();
        il2cpp_domain_thread = il2cpp_thread_attach(il2cpp_domain);
        is_il2cpp_attached = true;
    }

    return 0;
}

Il2CppClass **il2cpp_find_classes(Il2CppClass *base_class, size_t *outCount)
{
    *outCount = 0;

    size_t size = 0;
    Il2CppAssembly **assemblies = il2cpp_domain_get_assemblies(il2cpp_domain, &size);

    std::vector<Il2CppClass *> temp;

    for (size_t i = 0; i < size; i++)
    {
        Il2CppImage *image = il2cpp_assembly_get_image(assemblies[i]);
        if (!image)
            continue;

        size_t classCount = il2cpp_image_get_class_count(image);

        for (size_t j = 0; j < classCount; j++)
        {
            Il2CppClass *klass = il2cpp_image_get_class(image, j);
            if (!klass)
                continue;

            if (il2cpp_class_is_assignable_from(base_class, klass))
            {
                temp.push_back(klass);
            }
        }
    }

    if (temp.empty())
        return nullptr;

    Il2CppClass **result = (Il2CppClass **)malloc(sizeof(Il2CppClass *) * temp.size());
    memcpy(result, temp.data(), sizeof(Il2CppClass *) * temp.size());

    *outCount = temp.size();
    return result;
}

Il2CppClass **il2cpp_assembly_find_classes(const char *assemblyName, Il2CppClass *base_class, size_t *outCount)
{
    *outCount = 0;

    size_t size = 0;
    Il2CppAssembly **assemblies = il2cpp_domain_get_assemblies(il2cpp_domain, &size);

    std::vector<Il2CppClass *> temp;

    for (size_t i = 0; i < size; i++)
    {
        Il2CppImage *image = il2cpp_assembly_get_image(assemblies[i]);
        if (!image)
            continue;

        const char *name = nullptr;

        name = il2cpp_image_get_name(image);

        if (assemblyName)
        {
            if (!name || !strstr(name, assemblyName))
            {
                continue;
            }
        }

        size_t classCount = il2cpp_image_get_class_count(image);

        for (size_t j = 0; j < classCount; j++)
        {
            Il2CppClass *klass = il2cpp_image_get_class(image, j);
            if (!klass)
                continue;

            if (il2cpp_class_is_assignable_from(base_class, klass))
            {
                temp.push_back(klass);
            }
        }
    }

    if (temp.empty())
        return nullptr;

    Il2CppClass **result = (Il2CppClass **)malloc(sizeof(Il2CppClass *) * temp.size());
    memcpy(result, temp.data(), sizeof(Il2CppClass *) * temp.size());

    *outCount = temp.size();
    return result;
}

Il2CppClass *il2cpp_find_class(const char *assemblyName, const char *className)
{
    size_t size = 0;
    Il2CppAssembly **assemblies = il2cpp_domain_get_assemblies(il2cpp_domain, &size);
    Il2CppClass *targetClass = nullptr;

    for (size_t i = 0; i < size; i++)
    {
        Il2CppAssembly *assembly = assemblies[i];

        Il2CppImage *image = il2cpp_assembly_get_image(assembly);

        const char *name = nullptr;

        if (image)
            name = il2cpp_image_get_name(image);

        if (assemblyName)
        {
            if (!name || !strstr(name, assemblyName))
            {
                continue;
            }
        }

        size_t classCount = il2cpp_image_get_class_count(image);
        bool hookInstalled = false;

        for (size_t j = 0; j < classCount; j++)
        {
            Il2CppClass *klass = il2cpp_image_get_class(image, j);
            if (!klass)
                continue;

            const char *klassName = il2cpp_class_get_name(klass);
            if (!klassName)
                continue;

            const char *ns = il2cpp_class_get_namespace(klass);

            if (strcmp(klassName, className) == 0)
            {
                targetClass = klass;
                break;
            }
        }
    }

    return targetClass;
}

MethodInfo *il2cpp_class_get_method_by_result_type(
    Il2CppClass *klass,
    Il2CppClass *resultClass,
    bool isStatic = false,
    char *mName = NULL)
{
    void *iter = NULL;
    MethodInfo *method;

    while ((method = il2cpp_class_get_methods(klass, &iter)))
    {
        const char *methodName = il2cpp_method_get_name(method);

        if (mName != NULL && strcmp(methodName, mName) != 0)
        {
            continue;
        }

        const int params = il2cpp_method_get_param_count(method);

        if (params != 1)
        {
            continue;
        }

        uint32_t flags = il2cpp_method_get_flags(method, nullptr);
        bool isStaticMethod = (flags & METHOD_ATTRIBUTE_STATIC) != 0;

        if (isStaticMethod != isStatic)
        {
            continue;
        }

        Il2CppClass *returnType = il2cpp_method_get_return_type(method);

        if (!returnType)
            continue;

        if (il2cpp_class_from_type(returnType) == resultClass)
        {
            return method;
        }
    }

    return NULL;
}

MethodInfo *il2cpp_class_get_method_overload(
    Il2CppClass *klass,
    const char *name,
    const char **overloads,
    int overload_count,
    bool allowStatic)
{
    void *iter = NULL;
    MethodInfo *method;

    while ((method = il2cpp_class_get_methods(klass, &iter)))
    {
        const char *methodName = il2cpp_method_get_name(method);

        if (!methodName)
        {
            continue;
        }

        const int params = il2cpp_method_get_param_count(method);
        uint32_t flags = il2cpp_method_get_flags(method, nullptr);
        bool isStatic = (flags & METHOD_ATTRIBUTE_STATIC) != 0;

        if (strcmp(methodName, name) != 0)
            continue;

        if (params != overload_count)
            continue;

        if (!allowStatic && isStatic)
            continue;

        for (int i = 0; i < overload_count; i++)
        {
            Il2CppType *paramType = il2cpp_method_get_param(method, i);
            if (!paramType)
                continue;

            const char *type_name = il2cpp_type_get_name(paramType);
            if (!type_name)
                continue;

            if (strcmp(type_name, overloads[i]) == 0)
            {
                return method;
            }
        }
    }

    return NULL;
}

int read_boxed_int(Il2CppObject *obj)
{
    if (!obj)
        return 0;
    uint8_t *data = (uint8_t *)obj;
    return *(int32_t *)data;
}

bool il2cpp_property_can_write(PropertyInfo *prop)
{
    if (!prop)
        return false;

    MethodInfo *setter = il2cpp_property_get_set_method(prop);
    return setter != nullptr;
}

int il2cpp_read_enum_value(Il2CppObject *obj)
{
    if (!obj)
        return 0;

    void *unboxed = il2cpp_object_unbox(obj);
    if (!unboxed)
        return 0;

    return *(int *)unboxed;
}

Il2CppClass *il2cpp_get_obsolete_attr()
{
    Il2CppClass *s_obsoleteAttr = nullptr;

    if (!s_obsoleteAttr)
    {
        Il2CppImage *corlib = (Il2CppImage *)il2cpp_get_corlib();
        if (!corlib)
            return nullptr;

        s_obsoleteAttr = il2cpp_class_from_name(corlib, "System", "ObsoleteAttribute");
    }

    return s_obsoleteAttr;
}

bool il2cpp_class_has_attr(Il2CppClass *klass, Il2CppClass *attr)
{
    if (!klass || !attr)
        return false;

    return il2cpp_class_has_attribute(klass, attr);
}

bool il2cpp_prop_has_attr(PropertyInfo *prop, Il2CppClass *attr)
{
    if (!prop || !attr)
        return false;

    MethodInfo *getter = il2cpp_property_get_get_method(prop);
    if (getter && il2cpp_method_has_attribute(getter, attr))
        return true;

    return false;
}

bool il2cpp_method_has_attr(MethodInfo *getter, Il2CppClass *attr)
{
    if (!getter || !attr)
        return false;

    if (getter && il2cpp_method_has_attribute(getter, attr))
        return true;

    return false;
}

// must return a map of (name: string, value: int)
ProtoEnumEntry *il2cpp_proto_enum_get_values(Il2CppClass *enumKlass, size_t *outCount)
{
    if (!enumKlass || !outCount)
        return nullptr;

    *outCount = 0;

    void *iter = nullptr;
    FieldInfo *field = nullptr;
    std::vector<ProtoEnumEntry> entries;

    while ((field = il2cpp_class_get_fields(enumKlass, &iter)))
    {
        const char *name = il2cpp_field_get_name(field);
        if (strcmp(name, "value__") == 0)
            continue;

        uint32_t flags = il2cpp_field_get_flags(field);
        if (!(flags & 0x0010) && !(flags & 0x0040))
            continue;

        int32_t enumValue = 0;
        il2cpp_field_static_get_value(field, &enumValue);

        ProtoEnumEntry entry;
        entry.name = dup_cstr(name);
        entry.value = (int)enumValue;

        entries.push_back(entry);
    }

    if (entries.empty())
        return nullptr;

    size_t totalSize = entries.size() * sizeof(ProtoEnumEntry);
    ProtoEnumEntry *result = (ProtoEnumEntry *)malloc(totalSize);

    memcpy(result, entries.data(), totalSize);

    *outCount = entries.size();
    return result;
}

PropertyTypeRenderResult il2cpp_protobuff_full_property_type(PropertyInfoData *propData)
{
    PropertyTypeRenderResult result{};

    if (!propData)
        return result;

    std::string raw = propData->propertyTypeName ? propData->propertyTypeName : "";

    if (raw.empty() && propData->retKlass)
    {
        const char *ns = il2cpp_class_get_namespace(propData->retKlass);
        const char *nm = il2cpp_class_get_name(propData->retKlass);
        if (nm)
        {
            raw = (ns && *ns) ? (std::string(ns) + "." + nm) : std::string(nm);
        }
    }

    if (raw.empty())
        return result;

    std::string out = canonical_type_name(raw);

    if (out == raw && raw.find('.') == std::string::npos && propData->retKlass)
    {
        const char *ns = il2cpp_class_get_namespace(propData->retKlass);
        const char *nm = il2cpp_class_get_name(propData->retKlass);
        if (nm && ns && *ns)
        {
            std::string qualified = std::string(ns) + "." + nm;
            std::string qualifiedOut = canonical_type_name(qualified);
            if (!qualifiedOut.empty())
                out = qualifiedOut;
        }
    }

    result.propertyType = dup_cstr(out);

    if (!propData->isEnum)
    {
        result.imports = build_imports_for_type(result.propertyType);
    }

    return result;
}

static std::string protobuff_enum_declaration(Il2CppClass *num)
{
    std::stringstream ss;
    const char *enumName = il2cpp_class_get_name(num);
    ss << "  enum " << enumName << " {\n";
    size_t val_count = 0;
    ProtoEnumEntry *values = il2cpp_proto_enum_get_values(num, &val_count);

    for (size_t v = 0; v < val_count; v++)
    {
        ss << "    " << values[v].name << " = " << values[v].value << ";\n";
    }
    ss << "  }\n\n";

    return ss.str();
}

static std::string protobuff_enum_declaration(Il2cppProtoField *field)
{
    std::stringstream ss;
    ss << "  enum " << field->prop.prop.propertyType << " {\n";
    size_t val_count = 0;
    ProtoEnumEntry *values = il2cpp_proto_enum_get_values(field->prop.retKlass, &val_count);

    for (size_t v = 0; v < val_count; v++)
    {
        ss << "    " << values[v].name << " = " << values[v].value << ";\n";
    }
    ss << "  }\n\n";

    return ss.str();
}

PropertyInfoData il2cpp_get_prop_data(const char *assemblyName, PropertyInfo *prop, Il2CppClass *obsolete_attr)
{
    PropertyInfoData entry{};

    if (!prop)
        return entry;

    entry.getter = il2cpp_property_get_get_method(prop);
    entry.retType = il2cpp_method_get_return_type(entry.getter);
    entry.retKlass = il2cpp_class_from_type(entry.retType);
    entry.propertyClassName = il2cpp_class_get_name(entry.retKlass);
    entry.propertyTypeName = il2cpp_type_get_name(entry.retType);
    entry.propertyName = il2cpp_property_get_name(prop);
    entry.isEnum = il2cpp_class_is_enum(entry.retKlass);
    entry.is_writable = il2cpp_property_can_write(prop);
    entry.is_obsolete = obsolete_attr && il2cpp_method_has_attr(entry.getter, obsolete_attr);

    uint32_t flags = il2cpp_class_get_flags(entry.retKlass);
    uint32_t visibility = flags & 0x7;

    entry.is_nested = (visibility >= 0x2 && visibility <= 0x7);

    entry.prop = il2cpp_protobuff_full_property_type(&entry);

    if (!entry.isEnum &&
        (strstr(entry.prop.propertyType, "map<") || strstr(entry.prop.propertyType, "repeated ")))
    {
        for (auto const &imp : entry.prop.imports)
        {
            std::string name = imp;
            if (imp.size() >= 6 && imp.substr(imp.size() - 6) == ".proto")
            {
                name = imp.substr(0, imp.size() - 6);
            }

            Il2CppClass *targetClass = il2cpp_find_class(assemblyName, name.c_str());

            if (!targetClass)
                continue;
            if (!il2cpp_class_is_enum(targetClass))
                continue;

            entry.declaredTypes.insert(protobuff_enum_declaration(targetClass));
        }
    }

    return entry;
}

static std::string protobuff_message_to_string(Il2cppProtoMessage *msg)
{
    if (!msg)
    {
        return "";
    }

    std::stringstream writer;

    writer << "syntax = \"proto3\";\n";
    writer << "package " << msg->packageName << ";\n\n";

    for (auto const &imp : msg->imports)
    {
        writer << "import \"" << imp << "\";\n";
    }

    if (!msg->imports.empty())
        writer << "\n";

    writer << "message " << msg->messageName << " {\n";

    for (auto const &imp : msg->declarations)
    {
        writer << imp << "\n\n";
    }

    std::vector<int> all_tags;
    for (const auto &pair : msg->oneOfs)
    {
        all_tags.insert(all_tags.end(), pair.second.begin(), pair.second.end());
    }

    for (const Il2cppProtoField &field : msg->fields)
    {
        if (std::find(all_tags.begin(), all_tags.end(), field.id) != all_tags.end())
        {
            continue;
        }

        writer << "  ";

        if (field.hasHasProp)
        {
            writer << "optional ";
        }

        writer << field.prop.prop.propertyType << " " << field.prop.propertyName << " = " << field.id << ";\n";
    }

    for (const auto &pair : msg->oneOfs)
    {
        writer << "  oneof " << pair.first << " {\n";

        for (const int &fieldId : pair.second)
        {
            Il2cppProtoField *match = nullptr;

            for (size_t i = 0; i < msg->fields.size(); i++)
            {
                if (msg->fields[i].id == (int)fieldId)
                {
                    match = &msg->fields[i];
                    break;
                }
            }

            if (!match)
            {
                writer << "    // unknown oneof field = " << fieldId << "\n";
                continue;
            }

            writer << "    " << match->prop.prop.propertyType << " " << match->prop.propertyName << " = " << match->id << ";\n";
        }

        writer << "  }\n";
    }

    for (const Il2cppProtoField &field : msg->unknownFields)
    {
        writer << "  // unknown field" << field.prop.prop.propertyType << " " << field.prop.propertyName << " = ?;\n";
    }

    writer << "}\n";

    return writer.str();
}

Il2cppProtoMessage il2cpp_export_protobuff_message(Il2CppClass *klass, Il2CppClass *obsolete_attr)
{
    static std::map<std::string, Il2cppProtoMessage> proto_cache;

    const char *name = il2cpp_class_get_name(klass);
    const char *ns = il2cpp_class_get_namespace(klass);
    const char *assemblyName = il2cpp_class_get_assemblyname(klass);

    std::string full_name = (ns ? std::string(ns) + "." : "") + name;
    if (proto_cache.count(full_name))
        return proto_cache[full_name];

    Il2cppProtoMessage msg;
    msg.messageName = name;
    msg.packageName = assemblyName;
    msg.fullName = (std::string(assemblyName) + ".") + name;

    size_t fields_count = 0;
    FieldInfo **fields = il2cpp_class_get_fields_with_flags(
        klass,
        FIELD_ATTRIBUTE_PUBLIC | FIELD_ATTRIBUTE_STATIC | FIELD_ATTRIBUTE_LITERAL,
        &fields_count);

    std::vector<int> id_list;
    for (size_t i = 0; i < fields_count; i++)
    {
        int32_t val = 0;
        il2cpp_field_static_get_value(fields[i], &val);
        id_list.push_back(val);
    }

    size_t props_count = 0;
    PropertyInfo **props = il2cpp_class_get_properties_with_flags(
        klass,
        METHOD_ATTRIBUTE_PUBLIC,
        METHOD_ATTRIBUTE_STATIC | METHOD_ATTRIBUTE_VIRTUAL,
        &props_count);

    size_t fi = 0;
    for (size_t pi = 0; pi < props_count; pi++)
    {
        PropertyInfoData pData = il2cpp_get_prop_data(assemblyName, props[pi], obsolete_attr);

        if (strcmp(pData.propertyTypeName, "Parser") == 0 || strcmp(pData.propertyTypeName, "Descriptor") == 0)
            continue;

        if (strcmp(pData.prop.propertyType, "bool") == 0 && !pData.is_writable)
            continue;

        Il2CppClass *declaringType = pData.retKlass ? il2cpp_class_get_declaring_type(pData.retKlass) : nullptr;
        if (pData.isEnum && declaringType && strcmp(il2cpp_class_get_name(declaringType), name) == 0)
        {
            size_t e_count = 0;
            ProtoEnumEntry *e_vals = il2cpp_proto_enum_get_values(pData.retKlass, &e_count);
            std::vector<int> tags;
            for (size_t j = 0; j < e_count; j++)
            {
                if (e_vals[j].value > 0)
                    tags.push_back(e_vals[j].value);
            }

            msg.oneOfs[pData.propertyName] = tags;
            continue;
        }

        bool hasHasProp = false;
        if (pi + 1 < props_count)
        {
            PropertyInfoData next = il2cpp_get_prop_data(assemblyName, props[pi + 1], obsolete_attr);
            if (strcmp(next.prop.propertyType, "bool") == 0 && !next.is_writable)
            {
                hasHasProp = true;
            }
        }

        Il2cppProtoField field{};

        field.hasHasProp = hasHasProp;
        field.prop = pData;
        field.name = pData.propertyName;
        field.isObsolete = pData.is_obsolete;

        if (fi < id_list.size())
        {
            field.id = id_list[fi];
            msg.fields.push_back(field);
        }
        else
        {
            msg.unknownFields.push_back(field);
        }

        if (!pData.isEnum)
        {
            if (pData.declaredTypes.size() > 0)
            {
                for (std::string imp : pData.declaredTypes)
                {
                    msg.declarations.insert(imp);
                }
            }
            else
            {
                for (std::string &imp : pData.prop.imports)
                    msg.imports.insert(imp);
            }
        }
        else
        {
            msg.declarations.insert(protobuff_enum_declaration(&field));
        }

        fi++;
    }

    return msg;
}

extern "C" __declspec(dllexport) int il2cpp_locate_wrapper_packet(char *packetName)
{
    int attach_status = il2cpp_domain_attach();

    if (attach_status != 0)
    {
        log("[il2cpp] failed to attach, reason: %d", attach_status);
        return attach_status;
    }

    Il2CppClass *base = il2cpp_find_class("DotNetty.Transport", "ChannelDuplexHandler");
    if (!base)
    {
        log("[il2cpp] failed to find class 'ChannelDuplexHandler'");
        return 1;
    }

    size_t result;
    Il2CppClass **classes = il2cpp_assembly_find_classes("Core", base, &result);

    log("[il2cpp] found %d class(s) implementing 'ChannelDuplexHandler'", result);

    for (size_t i = 0; i < result; i++)
    {
        Il2CppClass *klass = classes[i];
        if (!klass)
            continue;

        size_t fields_count = 0;
        FieldInfo **fields = il2cpp_class_get_fields_with_flags(
            klass,
            FIELD_ATTRIBUTE_STATIC | FIELD_ATTRIBUTE_LITERAL,
            &fields_count);

        for (size_t i = 0; i < fields_count; i++)
        {
            Il2CppType *type = il2cpp_field_get_type(fields[i]);
            if (!type)
            {
                continue;
            }

            const char *fullName = il2cpp_type_get_name(type);
            const char *typeName = fullName;

            if (!typeName)
                continue;

            if (const char *lastDot = strrchr(fullName, '.'))
            {
                typeName = lastDot + 1;
            }

            if (strcmp(typeName, "String") != 0)
            {
                continue;
            }

            Il2CppString *il2cpp_str = nullptr;
            il2cpp_field_static_get_value(fields[i], &il2cpp_str);
            std::string value = utf16_to_utf8(il2cpp_string_chars(il2cpp_str));

            if (value == "type.ankama.com")
            {
                MethodInfo *method = il2cpp_class_get_method_from_name(klass, "Decode", 3);

                if (!method)
                    continue;

                Il2CppType *paramType = il2cpp_method_get_param(method, 1);

                if (!paramType)
                    continue;

                Il2CppClass *target = il2cpp_class_from_type(paramType);
                const char *className = il2cpp_class_get_name(target);
                const char *assemblyName = il2cpp_class_get_assemblyname(target);

                std::stringstream writer;

                writer << assemblyName << "." << className;

                strcpy(packetName, writer.str().c_str());
                return 0;
            }
        }
    }
}

extern "C" __declspec(dllexport) int il2cpp_locate_auth_packet(char *packetName)
{
    int attach_status = il2cpp_domain_attach();

    if (attach_status != 0)
    {
        log("[il2cpp] failed to attach, reason: %d", attach_status);
        return attach_status;
    }

    Il2CppClass *base = il2cpp_find_class("DotNetty.Transport", "ChannelHandlerAdapter");
    Il2CppClass *message_interface = il2cpp_find_class("Google.Protobuf", "IMessage");

    if (!base || !message_interface)
    {
        log("[il2cpp] failed to find class 'ChannelHandlerAdapter' or 'message_interface'");
        return 1;
    }

    size_t result;
    Il2CppClass **classes = il2cpp_assembly_find_classes("Core", base, &result);

    log("[il2cpp] found %d class(s) implementing 'ChannelHandlerAdapter'", result);

    for (size_t i = 0; i < result; i++)
    {
        Il2CppClass *klass = classes[i];
        if (!klass)
            continue;

        MethodInfo *method = il2cpp_class_get_method_by_result_type(klass, message_interface, true);

        if (!method)
            continue;

        Il2CppType *paramType = il2cpp_method_get_param(method, 0);

        if (!paramType)
            continue;

        const char *typeName = il2cpp_type_get_name(paramType);
        Il2CppClass *typeKlass = il2cpp_class_from_type(paramType);
        const char *assemblyName = il2cpp_class_get_assemblyname(typeKlass);

        std::stringstream writer;

        writer << assemblyName << "." << typeName;

        strcpy(packetName, writer.str().c_str());

        return 0;
    }

    log("[il2cpp] failed to find class inherting 'ChannelHandlerAdapter' in Core.*");
    return 1;
}

extern "C" __declspec(dllexport) int il2cpp_create_methods_hook(
    const char *prefix,
    const char *targetClassName,
    const char *targetMethodName)
{

    int attach_status = il2cpp_domain_attach();

    if (attach_status != 0)
    {
        log("[il2cpp] failed to attach, reason: %d", attach_status);
        return attach_status;
    }

    log("[il2cpp] initialized successfully");

    log("[il2cpp] namespace -> %s", prefix);
    log("[il2cpp] class -> %s", targetClassName);
    log("[il2cpp] method -> %s", targetMethodName);

    strncpy(currentMethodName, targetMethodName, sizeof(currentMethodName) - 1);
    currentMethodName[sizeof(currentMethodName) - 1] = '\0';

    Il2CppClass *targetClass = il2cpp_find_class(prefix, targetClassName);

    if (!targetClass)
    {
        log("[il2cpp] could not find target class '%s' in assembly '%s'", targetClassName, prefix);
        return 3;
    }

    const char *klassName = il2cpp_class_get_name(targetClass);
    void *miter = nullptr;
    MethodInfo *m = nullptr;

    while ((m = il2cpp_class_get_methods(targetClass, &miter)))
    {
        const char *methodName = il2cpp_method_get_name(m);

        if (!methodName)
        {
            continue;
        }

        const int params = il2cpp_method_get_param_count(m);
        uint32_t flags = il2cpp_method_get_flags(m, nullptr);
        bool isStatic = (flags & METHOD_ATTRIBUTE_STATIC) != 0;

        Il2CppType *fieldType = il2cpp_method_get_return_type(m);

        if (!fieldType)
        {
            continue;
        }

        const char *methodType = il2cpp_type_get_name(fieldType);
        void *target = *(void **)m;

        log("[il2cpp][%s][%s %s(%d) : %s] ptr = %p", klassName, isStatic ? "static" : "", methodName, params, methodType, target);

        if (params <= 5 && strcmp(methodName, targetMethodName) == 0)
        {
            log("[il2cpp][%s][%s %s(%d) : %s] creating hook %p.", klassName, isStatic ? "static" : "", methodName, params, methodType, target);

            std::string keyStr;

            for (uint32_t i = 0; i < params; i++)
            {
                Il2CppType *paramType = il2cpp_method_get_param(m, i);
                if (!paramType)
                    continue;

                const char *fullName = il2cpp_type_get_name(paramType);
                const char *typeName = fullName;
                if (!typeName)
                    continue;

                if (!keyStr.empty())
                    keyStr += "_";

                if (const char *lastDot = strrchr(fullName, '.'))
                {
                    typeName = lastDot + 1;
                }

                keyStr += typeName;
            }

            if (g_hooks.find(keyStr) != g_hooks.end())
            {
                continue;
            }

            LPVOID pDetour = nullptr;

            HookEntry entry{};
            entry.target = target;
            entry.method = m;
            entry.name = methodName;

            if (params == 1)
            {
                Bluz_t origBluz = nullptr;
                pDetour = &Hooked_Bluz;
                entry.original = origBluz;
            }
            else if (params == 2)
            {
                Bluz_TwoParams_t origBluz = nullptr;
                pDetour = &Hooked_Bluz_Two;
                entry.original = origBluz;
            }
            else if (params == 3)
            {
                Bluz_ThreeParams_t origBluz = nullptr;
                pDetour = &Hooked_Bluz_Three;
                entry.original = origBluz;
            }
            else if (params == 4)
            {
                Bluz_FourParams_t origBluz = nullptr;
                pDetour = &Hooked_Bluz_Four;
                entry.original = origBluz;
            }
            else if (params == 5)
            {
                Bluz_FiveParams_t origBluz = nullptr;
                pDetour = &Hooked_Bluz_Five;
                entry.original = origBluz;
            }
            else
            {
                Bluz_paramterless_t origBluz = nullptr;
                pDetour = &Hooked_Paramterless_Bluz;
                entry.original = origBluz;
            }

            MH_STATUS st = MH_CreateHook(
                target,
                pDetour,
                (LPVOID *)&entry.original);

            if (st != MH_OK)
            {
                char buf[256];
                sprintf(buf, "[il2cpp][%s] MH_CreateHook failed: %d\n", methodName, st);
                log(buf);
                return st;
            }

            st = MH_EnableHook(target);

            if (st != MH_OK)
            {
                char buf[256];
                sprintf(buf, "[il2cpp][%s] MH_EnableHook failed: %d\n", methodName, st);
                log(buf);
                return st;
            }

            g_hooks[keyStr] = entry;

            const char *str = keyStr.c_str();

            log("[il2cpp][%s][%s %s(%d) : %s] hook activated on key = %s.", klassName, isStatic ? "static" : "", methodName, params, methodType, str);
        }
    }

    return 0;
}

extern "C" __declspec(dllexport) void il2cpp_detach()
{
    if (!is_il2cpp_attached || !il2cpp_domain || !il2cpp_domain_thread)
    {
        return;
    }

    il2cpp_thread_detach(il2cpp_domain_thread);
}

extern "C" __declspec(dllexport) int il2cpp_hook_protobuff_parser()
{
    int attach_status = il2cpp_domain_attach();
    if (attach_status != 0)
    {
        log("[il2cpp] failed to attach, reason: %d", attach_status);
        return attach_status;
    }

    Il2CppClass *targetClass = il2cpp_find_class("Google.Protobuf", "MessageParser");

    if (!targetClass)
    {
        log("[il2cpp] could not find MessageParser");
        return 2;
    }

    const char *params[] = {"Google.Protobuf.CodedInputStream"};

    MethodInfo *targetMethod = il2cpp_class_get_method_overload(
        targetClass,
        "ParseFrom",
        params,
        1,
        false);

    if (!targetMethod)
    {
        log("[il2cpp] could not find ParseFrom(CodedInputStream input) Method");
        return 2;
    }

    void *target = *(void **)targetMethod;

    MH_STATUS st = MH_CreateHook(target, &parseFrom_hook, (LPVOID *)&org_parseFrom_hook);

    if (st != MH_OK)
    {
        char buf[256];
        sprintf(buf, "[il2cpp][MessageParser.ParseFrom] MH_CreateHook failed: %d\n", st);
        log(buf);
        return st;
    }

    st = MH_EnableHook(target);

    if (st != MH_OK)
    {
        char buf[256];
        sprintf(buf, "[il2cpp][MessageParser.ParseFrom] MH_EnableHook failed: %d\n", st);
        log(buf);
        return st;
    }

    log("[il2cpp] MessageParser.ParseFrom(CodedInputStream input) hook installed. (%p).", targetMethod);
}

extern "C" __declspec(dllexport) int il2cpp_export_protobuff_messages(char *assembly_prefix, char *json_out)
{
    int attach_status = il2cpp_domain_attach();
    if (attach_status != 0)
    {
        log("[il2cpp] failed to attach, reason: %d", attach_status);
        return attach_status;
    }

    Il2CppClass *base_class = il2cpp_find_class("Google.Protobuf", "IMessage");

    if (!base_class)
    {
        log("[il2cpp] could not locate IMessage interface.");
        return 1;
    }

    size_t count = 0;
    Il2CppClass **classes = il2cpp_find_classes(base_class, &count);

    if (!classes || count == 0)
    {
        log("[il2cpp] No classes found implementing IMessage interface.");
        return 1;
    }

    log("[il2cpp] found %d IMessage classe(s).", count);

    Il2CppClass *obsolete_attr = il2cpp_get_obsolete_attr();

    if (!obsolete_attr)
    {
        log("[il2cpp] could not find ObsoleteAttribute class.");
    }

    std::map<std::string, Il2cppProtoMessage> proto_map;

    for (size_t i = 0; i < count; i++)
    {
        Il2CppClass *klass = classes[i];
        if (!klass)
            continue;

        const char *assemblyName = il2cpp_class_get_assemblyname(klass);

        if (assembly_prefix && !strstr(assemblyName, assembly_prefix))
        {
            continue;
        }

        Il2cppProtoMessage message = il2cpp_export_protobuff_message(klass, obsolete_attr);

        if (!proto_map.count(message.fullName))
        {
            proto_map[message.fullName] = message;
        }
    }

    std::map<std::string, std::vector<Il2cppProtoMessage>> grouped;
    for (auto it = proto_map.begin(); it != proto_map.end(); ++it)
    {
        const Il2cppProtoMessage &msg = it->second;
        grouped[msg.packageName].push_back(msg);
    }

    std::stringstream json;
    json << "{\n";

    for (auto it = grouped.begin(); it != grouped.end(); ++it)
    {
        json << "  \"" << it->first << "\": [\n";

        const auto &msgs = it->second;
        for (size_t j = 0; j < msgs.size(); ++j)
        {

            std::string protoContent = protobuff_message_to_string((Il2cppProtoMessage *)&msgs[j]);

            json << "    {\n";
            json << "      \"name\": \"" << msgs[j].messageName << "\",\n";
            json << "      \"fullName\": \"" << msgs[j].fullName << "\",\n";
            json << "      \"proto\": \"" << escape_json_string(protoContent) << "\",\n";
            json << "      \"imports\": [";

            size_t imp_idx = 0;
            for (const auto &imp : msgs[j].imports)
            {
                json << "\"" << imp << "\"" << (++imp_idx < msgs[j].imports.size() ? ", " : "");
            }

            json << "]\n";
            json << "    }" << (j < msgs.size() - 1 ? "," : "") << "\n";
        }
        json << "  ]" << (std::next(it) != grouped.end() ? "," : "") << "\n";
    }
    json << "}";

    std::string result = json.str();
    strcpy(json_out, result.c_str());

    free(classes);
    il2cpp_detach();

    log("[il2cpp] protobuff messages dump completed.");

    return 0;
}

extern "C" __declspec(dllexport) int Init(
    int type,
    CaptureCallbackPtr readyCallback,
    EventFuncPtr EventFuncPtr,
    VisibilityEventFuncPtr visibilityFuncPtr,
    OnConnectFunctionPtr onConnectFunPtr,
    OnResolveFunc onResolvePtr)
{

    if (current_game_id > 0)
    {
        log("[Init] already initialized.");
        return 0;
    }

    log("[Init] Begin\n");

    MH_STATUS st = MH_Initialize();
    if (st != MH_OK)
    {
        char buf[256];
        sprintf(buf, "[Init] MH_Initialize failed: %d\n", st);
        log(buf);
        return st;
    }

    HMODULE hWs2 = GetModuleHandleW(L"ws2_32.dll");
    if (!hWs2)
        return 0;

    void *pConnect = GetProcAddress(hWs2, "connect");
    if (!pConnect)
        return 0;

    void *pWSAConnect = GetProcAddress(hWs2, "WSAConnect");
    void *pSendAddr = GetProcAddress(hWs2, "WSASend");
    void *pClose = GetProcAddress(hWs2, "closesocket");

    auto pw = GetProcAddress(hWs2, "GetAddrInfoW");

    MH_CreateHook(
        pw,
        hook_GetAddrInfoW,
        (void **)&real_GetAddrInfoW);

    MH_CreateHook(
        pConnect,
        &hook_connect,
        reinterpret_cast<void **>(&real_connect));

    MH_CreateHook(
        pClose,
        &hook_closesocket,
        reinterpret_cast<void **>(&real_closesocket));

    MH_CreateHook(
        pSendAddr,
        &hook_send,
        reinterpret_cast<LPVOID *>(&pSendTarget));

    HMODULE d3d11 = GetModuleHandleA("d3d11.dll");
    HMODULE dxgi = GetModuleHandleA("dxgi.dll");

    captureCallbackPtr = readyCallback;
    inputEventFuncPtr = EventFuncPtr;
    visibilityEventFuncPtr = visibilityFuncPtr;
    onConnectFuncPtr = onConnectFunPtr;
    onResolveFuncPtr = onResolvePtr;
    current_game_id = type;

    if (type == 1)
    {
        if (!d3d11)
            d3d11 = LoadLibraryA("d3d11.dll");

        if (!dxgi)
            dxgi = LoadLibraryA("dxgi.dll");

        if (!d3d11)
        {
            log("[Init] Failed to load d3d11.dll\n");
            return -10;
        }

        auto CreateDXGIFactory2 =
            (HRESULT(WINAPI *)(UINT, REFIID, void **))
                GetProcAddress(dxgi, "CreateDXGIFactory2");

        void *pDev = (void *)GetProcAddress(d3d11, "D3D11CreateDevice");
        void *pDevSC = (void *)GetProcAddress(d3d11, "D3D11CreateDeviceAndSwapChain");

        IDXGIFactory2 *factory = nullptr;
        if (SUCCEEDED(CreateDXGIFactory2(0, __uuidof(IDXGIFactory2), (void **)&factory)))
        {
            void **vtbl = *(void ***)factory;

            void *CreateSwapChainForHwnd_i = vtbl[15];

            MH_CreateHook(CreateSwapChainForHwnd_i, hkCreateSwapChainForHwnd,
                          (LPVOID *)&oCreateSwapChainForHwnd);

            MH_EnableHook(CreateSwapChainForHwnd_i);

            log("[+] Hooked CreateSwapChainForHwnd at %p", CreateSwapChainForHwnd_i);
        }

        if (!pDev || !pDevSC)
        {
            log("[Init] GetProcAddress failed\n");
            return -11;
        }

        st = MH_CreateHook(pDev, hkD3D11CreateDevice, (LPVOID *)&oD3D11CreateDevice);
        if (st != MH_OK)
        {
            char buf[256];
            sprintf(buf, "[Init] MH_CreateHook(Device) failed: %d\n", st);
            log(buf);
            return st;
        }
    }
    else
    {
        onAppReady();
    }

    st = MH_EnableHook(MH_ALL_HOOKS);
    if (st != MH_OK)
    {
        char buf[256];
        sprintf(buf, "[Init] MH_EnableHook failed: %d\n", st);
        log(buf);
        return st;
    }

    log("[Init] Hooks installed\n");

    return 1;
}

extern "C" __declspec(dllexport) bool IsReady()
{
    if (!g_swapchain || !g_device || !g_context)
    {
        log("g_swapchain or device or context is null");
        return false;
    }

    HRESULT hr = S_OK;
    ID3D12Resource *back = nullptr;

    hr = g_swapchain->GetBuffer(0, __uuidof(ID3D12Resource), (void **)&back);
    if (FAILED(hr) || !back)
    {
        log("GetBuffer(ID3D12Resource) failed: 0x%08X", (unsigned)hr);
        SAFE_RELEASE_PTR(back);
        return false;
    }

    ID3D12Device *device = nullptr;
    back->GetDevice(__uuidof(ID3D12Device), (void **)&device);
    if (!device)
    {
        log("back->GetDevice failed");
        SAFE_RELEASE_PTR(back);
        return false;
    }
    return true;
}

extern "C" __declspec(dllexport) bool GetFrame(uint8_t **buffer, uint32_t *sizeOut, uint32_t *wOut, uint32_t *hOut, uint32_t *pOut)
{
    std::lock_guard<std::mutex> guard(g_lock);
    if (!IsReady())
        return false;

    return g_grabber.Capture(buffer, sizeOut, wOut, hOut, pOut);
}

extern "C" __declspec(dllexport) void FreeFrameBuffer(uint8_t *buffer)
{
    if (buffer)
    {
        free(buffer);
    }
}

extern "C" __declspec(dllexport) void HideTargetWindow()
{
    if (!oHwnd)
        return;

    if (!g_saved)
    {
        GetWindowRect(oHwnd, &g_originalRect);
        g_originalExStyle = GetWindowLong(oHwnd, GWL_EXSTYLE);
        g_saved = true;
    }

    // ShowWindow(oHwnd, SW_MINIMIZE);

    LONG ex = GetWindowLong(oHwnd, GWL_EXSTYLE);
    ex &= ~WS_EX_APPWINDOW;
    ex |= WS_EX_TOOLWINDOW;
    ex |= WS_EX_LAYERED;
    ex &= ~WS_EX_TRANSPARENT;

    SetWindowLong(oHwnd, GWL_EXSTYLE, ex);

    SetLayeredWindowAttributes(oHwnd, 0, 0, LWA_ALPHA);

    SetWindowPos(oHwnd, HWND_BOTTOM, 0, 0, 0, 0,
                 SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_FRAMECHANGED);

    visibilityEventFuncPtr(0);
}

extern "C" __declspec(dllexport) void ShowTargetWindow()
{
    if (!oHwnd || !g_originalExStyle)
        return;

    ShowWindow(oHwnd, SW_RESTORE);

    SetWindowLong(oHwnd, GWL_EXSTYLE, g_originalExStyle);
    SetLayeredWindowAttributes(oHwnd, 0, 255, LWA_ALPHA);

    SetWindowPos(oHwnd, HWND_TOPMOST, 0, 0, 0, 0,
                 SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW);

    BringWindowToTop(oHwnd);
    SetFocus(oHwnd);

    visibilityEventFuncPtr(1);
}

extern "C" __declspec(dllexport) void TypeWindow(const wchar_t *text)
{
    if (!oHwnd || !text)
        return;

    for (const wchar_t *p = text; *p; p++)
    {
        wchar_t ch = *p;

        if (ch >= L' ' && ch != 0x7F)
        {
            PostMessage(oHwnd, WM_CHAR, (WPARAM)ch, 0);
        }
        else
        {
            SHORT vk = VkKeyScanW(ch);
            if (vk != -1)
            {
                BYTE key = LOBYTE(vk);

                PostMessage(oHwnd, WM_KEYDOWN, key, 0);
                PostMessage(oHwnd, WM_KEYUP, key, 0);
            }
        }
    }
}

extern "C" __declspec(dllexport) void ClickWindowAt(int clientX, int clientY)
{
    if (!oHwnd)
        return;

    POINT pt{clientX, clientY};
    // ClientToScreen(oHwnd, &pt);

    HWND target = ChildWindowFromPoint(oHwnd, pt);
    if (!target)
        target = oHwnd;

    LPARAM pos = MAKELPARAM(pt.x, pt.y);

    SendMessage(target, WM_MOUSEMOVE, 0, pos);
    SendMessage(target, WM_LBUTTONDOWN, MK_LBUTTON, pos);
    SendMessage(target, WM_LBUTTONUP, 0, pos);
}

extern "C" __declspec(dllexport) void ShowTargetWindow_ForInput()
{
    if (!oHwnd)
        return;

    LONG ex = GetWindowLong(oHwnd, GWL_EXSTYLE);

    ex |= WS_EX_LAYERED;
    ex &= ~WS_EX_TRANSPARENT;
    SetWindowLong(oHwnd, GWL_EXSTYLE, ex);

    SetLayeredWindowAttributes(oHwnd, 0, 2, LWA_ALPHA);

    SetWindowPos(
        oHwnd,
        HWND_TOPMOST,
        0, 0, 0, 0,
        SWP_NOMOVE |
            SWP_NOSIZE |
            SWP_NOACTIVATE |
            SWP_SHOWWINDOW);
}

extern "C" __declspec(dllexport) void ClickRawWindowAt(int clientX, int clientY, int hide)
{
    if (!oHwnd)
        return;

    POINT screen{};
    screen.x = clientX;
    screen.y = clientY;
    ClientToScreen(oHwnd, &screen);

    int screenW = GetSystemMetrics(SM_CXSCREEN);
    int screenH = GetSystemMetrics(SM_CYSCREEN);

    LONG absX = (screen.x * 65535) / (screenW - 1);
    LONG absY = (screen.y * 65535) / (screenH - 1);

    INPUT inputs[3] = {};

    inputs[0].type = INPUT_MOUSE;
    inputs[0].mi.dx = absX;
    inputs[0].mi.dy = absY;
    inputs[0].mi.dwFlags = MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_MOVE;

    inputs[1].type = INPUT_MOUSE;
    inputs[1].mi.dwFlags = MOUSEEVENTF_LEFTDOWN;

    inputs[2].type = INPUT_MOUSE;
    inputs[2].mi.dwFlags = MOUSEEVENTF_LEFTUP;

    // SetWindowLong(oHwnd, GWL_EXSTYLE, g_originalExStyle);

    if (hide > 0)
        ShowTargetWindow_ForInput();

    SendInput(3, inputs, sizeof(INPUT));

    if (hide > 0)
        HideTargetWindow();
    else
        ShowTargetWindow();
}

extern "C" __declspec(dllexport) void CloseTargetWindow()
{
    if (!oHwnd)
        return;

    PostMessage(oHwnd, WM_CLOSE, 0, 0);
}

extern "C" __declspec(dllexport) void ResizeWindow(int width, int height)
{
    if (!oHwnd)
        return;

    RECT r;
    GetWindowRect(oHwnd, &r);

    int targetW = width;
    int targetH = height;

    SendMessage(oHwnd, WM_SYSCOMMAND, SC_SIZE + WMSZ_BOTTOMRIGHT, 0);
    Sleep(15);

    SetWindowPos(
        oHwnd,
        nullptr,
        r.left,
        r.top,
        targetW,
        targetH,
        SWP_NOZORDER | SWP_NOACTIVATE);

    Sleep(10);

    SendMessage(oHwnd, WM_EXITSIZEMOVE, 0, 0);
}