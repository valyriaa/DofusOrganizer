#pragma once
#include <stdint.h>
#include <Windows.h>

typedef void (*CaptureCallbackPtr)(const wchar_t *envBlock, size_t byteSize);
typedef void (*EventFuncPtr)(UINT msg, UINT wParam, LONG lParam);
typedef void (*VisibilityEventFuncPtr)(int isVisible);
typedef bool (*OnConnectFunctionPtr)(
    const char* host,
    int port,

    char* outHost,
    int outHostSize,

    int* outPort
);

typedef int (*OnResolveFunc)(
    const char* host,
    char* newHost,
    int newHostSize
);

extern "C" __declspec(dllexport) int Init(
    int Type, CaptureCallbackPtr onReady,
    EventFuncPtr onEvents,
    VisibilityEventFuncPtr onVisibility,
    OnConnectFunctionPtr onConnect,
    OnResolveFunc onResolve);

extern "C" __declspec(dllexport) bool Ready();
extern "C" __declspec(dllexport) bool GetFrame(uint8_t* buffer, uint32_t* sizeOut, uint32_t* wOut, uint32_t* hOut);
extern "C" __declspec(dllexport) void FreeFrameBuffer(uint8_t* buffer);
extern "C" __declspec(dllexport) void HideTargetWindow();
extern "C" __declspec(dllexport) void ShowTargetWindow();
extern "C" __declspec(dllexport) void ClickWindowAt(int x, int y);
extern "C" __declspec(dllexport) void ClickRawWindowAt(int clientX, int clientY);
extern "C" __declspec(dllexport) void ResizeWindow(int width, int height);
extern "C" __declspec(dllexport) void TypeWindow(const wchar_t* text);
extern "C" __declspec(dllexport) void NativeClientToScreen(HWND hwnd, POINT* pt);
extern "C" __declspec(dllexport) void CloseTargetWindow();


extern "C" __declspec(dllexport) int il2cpp_create_methods_hook(
    const char *prefix,
    const char *targetClassName,
    const char *targetMethodName
);

extern "C" __declspec(dllexport) const char *il2cpp_get_unity_version();
extern "C" __declspec(dllexport) int il2cpp_export_protobuff_messages(char *assembly_prefix, char *json_out);
extern "C" __declspec(dllexport) int il2cpp_hook_protobuff_parser();
extern "C" __declspec(dllexport) int il2cpp_locate_auth_packet(char *packetName);
extern "C" __declspec(dllexport) int il2cpp_locate_wrapper_packet(char *packetName);

extern "C" __declspec(dllexport) void il2cpp_detach();