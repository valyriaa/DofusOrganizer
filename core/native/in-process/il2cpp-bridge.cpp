#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <iomanip>
#include <limits>
#include <locale>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

#ifdef _WIN32
#include <Windows.h>
#define BRIDGE_EXPORT extern "C" __declspec(dllexport)
static void *bridge_export(const char *name) {
    HMODULE module = GetModuleHandleA("GameAssembly.dll");
    return module ? reinterpret_cast<void *>(GetProcAddress(module, name)) : nullptr;
}
#else
// A test executable supplies this resolver; the application builds this file on Windows.
#define BRIDGE_EXPORT extern "C"
extern "C" void *organizer_il2cpp_test_resolve(const char *name);
static void *bridge_export(const char *name) { return organizer_il2cpp_test_resolve(name); }
#endif

namespace {
// Expected failures must not be C++ exceptions: on Windows Frida's default
// NativeFunction exception handler can intercept the SEH used by a C++ throw
// before this DLL's catch block receives it.
struct Failure {
    std::string code, message;
    void set(const char *c, const std::string &m) { code = c; message = m; }
};

std::string fail(Failure &error, const char *code, const std::string &message) {
    error.set(code, message);
    return {};
}

std::string quoted(const char *value, size_t length) {
    if (!value) return "null";
    std::ostringstream out;
    out << '"';
    const unsigned char *bytes = reinterpret_cast<const unsigned char *>(value);
    for (size_t i = 0; i < length; ++i) {
        const unsigned char byte = bytes[i];
        switch (byte) {
        case '"': out << "\\\""; break;
        case '\\': out << "\\\\"; break;
        case '\n': out << "\\n"; break;
        case '\r': out << "\\r"; break;
        case '\t': out << "\\t"; break;
        default:
            if (byte < 0x20) {
                const char hex[] = "0123456789abcdef";
                out << "\\u00" << hex[byte >> 4] << hex[byte & 15];
            } else out << static_cast<char>(byte);
        }
    }
    out << '"';
    return out.str();
}

std::string quoted(const char *value) { return quoted(value, value ? std::strlen(value) : 0); }

std::string utf8(const uint16_t *chars, size_t length) {
    std::string out;
    for (size_t i = 0; i < length; ++i) {
        uint32_t code = chars[i];
        if (code >= 0xd800 && code <= 0xdbff && i + 1 < length && chars[i + 1] >= 0xdc00 && chars[i + 1] <= 0xdfff) {
            code = 0x10000 + ((code - 0xd800) << 10) + (chars[++i] - 0xdc00);
        } else if (code >= 0xd800 && code <= 0xdfff) code = 0xfffd;
        if (code < 0x80) out.push_back(static_cast<char>(code));
        else if (code < 0x800) {
            out.push_back(static_cast<char>(0xc0 | (code >> 6)));
            out.push_back(static_cast<char>(0x80 | (code & 0x3f)));
        } else if (code < 0x10000) {
            out.push_back(static_cast<char>(0xe0 | (code >> 12)));
            out.push_back(static_cast<char>(0x80 | ((code >> 6) & 0x3f)));
            out.push_back(static_cast<char>(0x80 | (code & 0x3f)));
        } else {
            out.push_back(static_cast<char>(0xf0 | (code >> 18)));
            out.push_back(static_cast<char>(0x80 | ((code >> 12) & 0x3f)));
            out.push_back(static_cast<char>(0x80 | ((code >> 6) & 0x3f)));
            out.push_back(static_cast<char>(0x80 | (code & 0x3f)));
        }
    }
    return out;
}

template <typename T> T resolve(const char *name) { return reinterpret_cast<T>(bridge_export(name)); }
template <typename T> bool require(T value, const char *name, Failure &error) {
    if (value) return true;
    error.set("IL2CPP_EXPORT_MISSING", std::string("Required runtime export is unavailable: ") + name);
    return false;
}

struct Runtime {
    using DomainGet = void *(*)();
    using ThreadCurrent = void *(*)();
    using ThreadAttach = void *(*)(void *);
    using ThreadDetach = void (*)(void *);
    using Assemblies = const void **(*)(const void *, size_t *);
    using AssemblyImage = const void *(*)(const void *);
    using ImageName = const char *(*)(const void *);
    using ImageCount = size_t (*)(const void *);
    using ImageClass = void *(*)(const void *, size_t);
    using ClassName = const char *(*)(void *);
    using ClassMembers = void *(*)(void *, void **);
    using ClassRelated = void *(*)(void *);
    using ClassImage = const void *(*)(void *);
    using ClassPredicate = bool (*)(const void *);
    using ClassType = const void *(*)(void *);
    using MemberName = const char *(*)(void *);
    using MemberType = const void *(*)(void *);
    using MemberFlags = uint32_t (*)(void *);
    using MethodFlags = uint32_t (*)(const void *, uint32_t *);
    using MethodCount = uint32_t (*)(const void *);
    using MethodParam = const void *(*)(const void *, uint32_t);
    using TypeName = char *(*)(const void *);
    using Free = void (*)(void *);
    using ResolveIcall = void *(*)(const char *);
    using RuntimeInvoke = void *(*)(const void *, void *, void **, void **);
    using StringLength = int32_t (*)(void *);
    using StringChars = const uint16_t *(*)(void *);
    using TypeCode = int (*)(const void *);
    using StaticFieldGet = void (*)(void *, void *);
    using FieldOffset = size_t (*)(void *);
    using ClassFromType = void *(*)(const void *);

    DomainGet domainGet = resolve<DomainGet>("il2cpp_domain_get");
    ThreadCurrent threadCurrent = resolve<ThreadCurrent>("il2cpp_thread_current");
    ThreadAttach threadAttach = resolve<ThreadAttach>("il2cpp_thread_attach");
    ThreadDetach threadDetach = resolve<ThreadDetach>("il2cpp_thread_detach");
    Assemblies assemblies = resolve<Assemblies>("il2cpp_domain_get_assemblies");
    AssemblyImage assemblyImage = resolve<AssemblyImage>("il2cpp_assembly_get_image");
    ImageName imageName = resolve<ImageName>("il2cpp_image_get_name");
    ImageCount imageCount = resolve<ImageCount>("il2cpp_image_get_class_count");
    ImageClass imageClass = resolve<ImageClass>("il2cpp_image_get_class");
    ClassName className = resolve<ClassName>("il2cpp_class_get_name");
    ClassName classNamespace = resolve<ClassName>("il2cpp_class_get_namespace");
    ClassRelated classParent = resolve<ClassRelated>("il2cpp_class_get_parent");
    ClassMembers classInterfaces = resolve<ClassMembers>("il2cpp_class_get_interfaces");
    ClassImage classImage = resolve<ClassImage>("il2cpp_class_get_image");
    ClassType classType = resolve<ClassType>("il2cpp_class_get_type");
    ClassType enumBase = resolve<ClassType>("il2cpp_class_enum_basetype");
    ClassPredicate classIsEnum = resolve<ClassPredicate>("il2cpp_class_is_enum");
    ClassPredicate classIsGeneric = resolve<ClassPredicate>("il2cpp_class_is_generic");
    ClassPredicate classIsInflated = resolve<ClassPredicate>("il2cpp_class_is_inflated");
    ClassPredicate classIsValueType = resolve<ClassPredicate>("il2cpp_class_is_valuetype");
    TypeCode typeCode = resolve<TypeCode>("il2cpp_type_get_type");
    StaticFieldGet staticFieldGet = resolve<StaticFieldGet>("il2cpp_field_static_get_value");
    FieldOffset fieldOffset = resolve<FieldOffset>("il2cpp_field_get_offset");
    ClassFromType classFromType = resolve<ClassFromType>("il2cpp_class_from_type");
    ClassMembers classFields = resolve<ClassMembers>("il2cpp_class_get_fields");
    ClassMembers classMethods = resolve<ClassMembers>("il2cpp_class_get_methods");
    ClassMembers classProperties = resolve<ClassMembers>("il2cpp_class_get_properties");
    MemberName fieldName = resolve<MemberName>("il2cpp_field_get_name");
    MemberType fieldType = resolve<MemberType>("il2cpp_field_get_type");
    MemberFlags fieldFlags = resolve<MemberFlags>("il2cpp_field_get_flags");
    MemberName methodName = resolve<MemberName>("il2cpp_method_get_name");
    MemberType methodReturn = resolve<MemberType>("il2cpp_method_get_return_type");
    MethodFlags methodFlags = resolve<MethodFlags>("il2cpp_method_get_flags");
    MethodCount methodCount = resolve<MethodCount>("il2cpp_method_get_param_count");
    MethodParam methodParam = resolve<MethodParam>("il2cpp_method_get_param");
    MemberName propertyName = resolve<MemberName>("il2cpp_property_get_name");
    MemberType propertyGetter = resolve<MemberType>("il2cpp_property_get_get_method");
    MemberType propertySetter = resolve<MemberType>("il2cpp_property_get_set_method");
    TypeName typeName = resolve<TypeName>("il2cpp_type_get_name");
    Free freeRuntime = resolve<Free>("il2cpp_free");
    ResolveIcall resolveIcall = resolve<ResolveIcall>("il2cpp_resolve_icall");
    RuntimeInvoke runtimeInvoke = resolve<RuntimeInvoke>("il2cpp_runtime_invoke");
    StringLength stringLength = resolve<StringLength>("il2cpp_string_length");
    StringChars stringChars = resolve<StringChars>("il2cpp_string_chars");

    bool ready() const { return domainGet && domainGet(); }
    bool hasMetadata() const {
        return assemblies && assemblyImage && imageName && imageCount && imageClass && className && classNamespace;
    }
    bool requireMetadata(Failure &error) const {
        return require(assemblies, "il2cpp_domain_get_assemblies", error)
            && require(assemblyImage, "il2cpp_assembly_get_image", error)
            && require(imageName, "il2cpp_image_get_name", error)
            && require(imageCount, "il2cpp_image_get_class_count", error)
            && require(imageClass, "il2cpp_image_get_class", error)
            && require(className, "il2cpp_class_get_name", error)
            && require(classNamespace, "il2cpp_class_get_namespace", error);
    }
    bool hasManagedVersion() const {
        return hasMetadata() && classMethods && methodName && methodReturn && methodFlags && methodCount && typeName && freeRuntime && runtimeInvoke;
    }
    std::string typeString(const void *type) const {
        if (!type) return "null";
        char *name = typeName(type);
        if (!name) return "null";
        std::string result = quoted(name);
        freeRuntime(name);
        return result;
    }
};

struct AttachedThread {
    const Runtime &runtime;
    void *attached = nullptr;
    bool ok = false;
    explicit AttachedThread(const Runtime &r, Failure &error) : runtime(r) {
        void *domain = r.domainGet ? r.domainGet() : nullptr;
        if (!domain) { error.set("IL2CPP_NOT_READY", "GameAssembly or its IL2CPP domain is not ready."); return; }
        if (!require(r.threadCurrent, "il2cpp_thread_current", error)
            || !require(r.threadAttach, "il2cpp_thread_attach", error)
            || !require(r.threadDetach, "il2cpp_thread_detach", error)) return;
        if (!r.threadCurrent()) {
            attached = r.threadAttach(domain);
            if (!attached) { error.set("IL2CPP_ATTACH_FAILED", "Could not attach the current thread to the IL2CPP domain."); return; }
        }
        ok = true;
    }
    ~AttachedThread() { if (attached) runtime.threadDetach(attached); }
};

bool matches(const char *value, const char *filter) {
    return !filter || !*filter || (value && std::strstr(value, filter));
}

struct FoundClass { void *klass; const char *assembly; };
std::vector<FoundClass> findClasses(const Runtime &r, const char *assembly, const char *ns, const char *name, bool exact, Failure &error) {
    if (!r.requireMetadata(error)) return {};
    size_t count = 0;
    const void **assemblies = r.assemblies(r.domainGet(), &count);
    if (!assemblies && count) { error.set("IL2CPP_ENUMERATION_FAILED", "Could not enumerate IL2CPP assemblies."); return {}; }
    std::vector<FoundClass> found;
    for (size_t i = 0; i < count; ++i) {
        const void *image = r.assemblyImage(assemblies[i]);
        if (!image) continue;
        const char *imageName = r.imageName(image);
        if (assembly && *assembly && (!imageName || std::strcmp(imageName, assembly))) continue;
        const size_t total = r.imageCount(image);
        for (size_t j = 0; j < total; ++j) {
            void *klass = r.imageClass(image, j);
            if (!klass) continue;
            const char *className = r.className(klass);
            const char *classNs = r.classNamespace(klass);
            if (!className) continue;
            if (ns && (exact || *ns) && std::strcmp(classNs ? classNs : "", ns)) continue;
            if (exact ? (!name || std::strcmp(className, name)) : !matches(className, name)) continue;
            found.push_back({klass, imageName});
        }
    }
    return found;
}

std::string classJson(const Runtime &r, const FoundClass &item) {
    std::ostringstream out;
    out << "{\"assembly\":" << quoted(item.assembly)
        << ",\"namespace\":" << quoted(r.classNamespace(item.klass))
        << ",\"name\":" << quoted(r.className(item.klass)) << "}";
    return out.str();
}

std::string page(const std::vector<std::string> &items, uint32_t offset, uint32_t limit) {
    const size_t begin = std::min<size_t>(offset, items.size());
    const size_t end = std::min<size_t>(begin + limit, items.size());
    std::ostringstream out;
    out << "{\"items\":[";
    for (size_t i = begin; i < end; ++i) { if (i != begin) out << ','; out << items[i]; }
    out << "],\"total\":" << items.size() << ",\"nextOffset\":";
    if (end < items.size()) out << end; else out << "null";
    out << '}';
    return out.str();
}

std::string unityVersion(const Runtime &r, Failure &error) {
    if (!require(r.stringLength, "il2cpp_string_length", error) || !require(r.stringChars, "il2cpp_string_chars", error)) return {};
    void *value = nullptr;
    // Recent Unity versions implement this public getter as a managed wrapper
    // over get_unityVersion_Injected(ManagedSpanWrapper&), rather than the
    // old no-argument string-returning internal call. Let IL2CPP invoke the
    // managed getter so the correct generated binding is used for each version.
    if (r.hasManagedVersion()) {
        std::vector<FoundClass> classes = findClasses(r, "UnityEngine.CoreModule.dll", "UnityEngine", "Application", true, error);
        if (!error.code.empty()) return {};
        if (classes.empty()) classes = findClasses(r, "UnityEngine.dll", "UnityEngine", "Application", true, error);
        if (!error.code.empty()) return {};
        if (classes.size() > 1) return fail(error, "IL2CPP_CLASS_AMBIGUOUS", "UnityEngine.Application is ambiguous.");
        if (!classes.empty()) {
            void *iter = nullptr, *candidate = nullptr, *method = nullptr;
            while ((method = r.classMethods(classes[0].klass, &iter))) {
                const char *methodName = r.methodName(method);
                if (!methodName || std::strcmp(methodName, "get_unityVersion") || r.methodCount(method) != 0) continue;
                uint32_t implementationFlags = 0;
                if (!(r.methodFlags(method, &implementationFlags) & 0x10) || r.typeString(r.methodReturn(method)) != "\"System.String\"") continue;
                if (candidate) return fail(error, "IL2CPP_METHOD_AMBIGUOUS", "Unity version getter is ambiguous.");
                candidate = method;
            }
            if (candidate) {
                void *exception = nullptr;
                value = r.runtimeInvoke(candidate, nullptr, nullptr, &exception);
                if (exception) return fail(error, "IL2CPP_CALL_FAILED", "Unity version getter raised a managed exception.");
                if (!value) return fail(error, "IL2CPP_CALL_FAILED", "Unity version getter returned null.");
            }
        }
    }
    if (!value) {
        if (!require(r.resolveIcall, "il2cpp_resolve_icall", error)) return {};
        void *method = r.resolveIcall("UnityEngine.Application::get_unityVersion");
        if (!method) return fail(error, "IL2CPP_METHOD_NOT_FOUND", "Unity version getter and legacy internal call are unavailable.");
        using GetVersion = void *(*)();
        value = reinterpret_cast<GetVersion>(method)();
        if (!value) return fail(error, "IL2CPP_CALL_FAILED", "Unity version internal call returned null.");
    }
    const int32_t length = r.stringLength(value);
    const uint16_t *chars = r.stringChars(value);
    if (length < 0 || length > 1024 || (!chars && length)) return fail(error, "IL2CPP_CALL_FAILED", "Unity version string is invalid.");
    const std::string version = utf8(chars, static_cast<size_t>(length));
    return std::string("{\"version\":") + quoted(version.c_str()) + '}';
}

std::string execute(const char *operation, const char *assembly, const char *ns, const char *name, const char *filter, uint32_t offset, uint32_t limit, Failure &error) {
    if (!operation) return fail(error, "INVALID_ARGUMENT", "An IL2CPP operation is required.");
    Runtime r;
    if (!std::strcmp(operation, "status")) {
        std::ostringstream out;
        out << "{\"available\":" << (r.ready() ? "true" : "false")
            << ",\"metadata\":" << (r.hasMetadata() ? "true" : "false")
            << ",\"threadAttachment\":" << (r.threadCurrent && r.threadAttach && r.threadDetach ? "true" : "false")
            << ",\"runtimeVersion\":" << ((r.hasManagedVersion() || r.resolveIcall) && r.stringLength && r.stringChars ? "true" : "false")
            << ",\"relationships\":" << (r.hasMetadata() && r.classParent && r.classInterfaces && r.classImage && r.classType && r.classIsEnum && r.classIsGeneric && r.classIsInflated && r.classIsValueType && r.typeName && r.freeRuntime ? "true" : "false")
            << ",\"enumValues\":" << (r.hasMetadata() && r.classIsEnum && r.enumBase && r.typeCode && r.classFields && r.fieldName && r.fieldFlags && r.staticFieldGet && r.typeName && r.freeRuntime ? "true" : "false")
            << ",\"staticFields\":" << (r.hasMetadata() && r.classFields && r.fieldName && r.fieldType && r.fieldFlags && r.fieldOffset && r.typeCode && r.staticFieldGet && r.typeName && r.freeRuntime ? "true" : "false")
            << ",\"objectAccess\":false,\"invocation\":false,\"methodObservation\":false}";
        return out.str();
    }
    AttachedThread attached(r, error);
    if (!attached.ok) return {};
    if (!std::strcmp(operation, "unityVersion")) return unityVersion(r, error);
    if (!std::strcmp(operation, "assemblies")) {
        if (!require(r.assemblies, "il2cpp_domain_get_assemblies", error)
            || !require(r.assemblyImage, "il2cpp_assembly_get_image", error)
            || !require(r.imageName, "il2cpp_image_get_name", error)) return {};
        size_t count = 0;
        const void **all = r.assemblies(r.domainGet(), &count);
        if (!all && count) return fail(error, "IL2CPP_ENUMERATION_FAILED", "Could not enumerate IL2CPP assemblies.");
        std::vector<std::string> items;
        for (size_t i = 0; i < count; ++i) {
            const void *image = r.assemblyImage(all[i]);
            const char *imageName = image ? r.imageName(image) : nullptr;
            if (imageName && matches(imageName, filter)) items.push_back(std::string("{\"name\":") + quoted(imageName) + '}');
        }
        return page(items, offset, limit);
    }
    const bool isClasses = !std::strcmp(operation, "classes");
    const bool isClass = !std::strcmp(operation, "class");
    const bool isFields = !std::strcmp(operation, "fields");
    const bool isMethods = !std::strcmp(operation, "methods");
    const bool isProperties = !std::strcmp(operation, "properties");
    const bool isRelationships = !std::strcmp(operation, "relationships");
    const bool isEnumValues = !std::strcmp(operation, "enumValues");
    const bool isStaticField = !std::strcmp(operation, "staticField");
    if (!isClasses && !isClass && !isFields && !isMethods && !isProperties && !isRelationships && !isEnumValues && !isStaticField) return fail(error, "IL2CPP_OPERATION_UNSUPPORTED", std::string("Unsupported IL2CPP operation: ") + operation);
    if (!isClasses && (!assembly || !*assembly || !name || !*name)) return fail(error, "INVALID_ARGUMENT", "Assembly and class name are required.");
    std::vector<FoundClass> classes = findClasses(r, assembly, ns, name, !isClasses, error);
    if (!error.code.empty()) return {};
    if (isClasses) {
        std::vector<std::string> items;
        for (const auto &item : classes) items.push_back(classJson(r, item));
        return page(items, offset, limit);
    }
    if (classes.empty()) return fail(error, "IL2CPP_CLASS_NOT_FOUND", "The requested class was not found.");
    if (classes.size() != 1) return fail(error, "IL2CPP_CLASS_AMBIGUOUS", "The class name matches multiple classes; specify its exact assembly and namespace.");
    if (isClass) return classJson(r, classes[0]);
    void *klass = classes[0].klass;
    if (isStaticField) {
        if (!filter || !*filter) return fail(error, "INVALID_ARGUMENT", "An exact static field name is required.");
        if (!require(r.classFields, "il2cpp_class_get_fields", error) || !require(r.fieldName, "il2cpp_field_get_name", error)
            || !require(r.fieldType, "il2cpp_field_get_type", error) || !require(r.fieldFlags, "il2cpp_field_get_flags", error)
            || !require(r.fieldOffset, "il2cpp_field_get_offset", error) || !require(r.typeCode, "il2cpp_type_get_type", error)
            || !require(r.staticFieldGet, "il2cpp_field_static_get_value", error) || !require(r.typeName, "il2cpp_type_get_name", error)
            || !require(r.freeRuntime, "il2cpp_free", error)) return {};
        void *iter = nullptr, *field = nullptr, *selected = nullptr;
        while ((field = r.classFields(klass, &iter))) {
            const char *fieldName = r.fieldName(field);
            if (!fieldName || std::strcmp(fieldName, filter)) continue;
            if (selected) return fail(error, "IL2CPP_FIELD_AMBIGUOUS", "Multiple declared fields have that name.");
            selected = field;
        }
        if (!selected) return fail(error, "IL2CPP_FIELD_NOT_FOUND", "The requested field was not found on the class.");
        const uint32_t flags = r.fieldFlags(selected);
        if (!(flags & 0x10)) return fail(error, "IL2CPP_FIELD_NOT_STATIC", "The requested field is not static.");
        if (!(flags & 0x40) && r.fieldOffset(selected) == static_cast<size_t>(-1)) return fail(error, "IL2CPP_THREAD_STATIC_UNSUPPORTED", "Thread-static fields are not supported.");
        const void *type = r.fieldType(selected);
        if (!type) return fail(error, "IL2CPP_TYPE_UNSUPPORTED", "The field type is unavailable.");
        int code = r.typeCode(type);
        if (code == 0x11) { // IL2CPP_TYPE_VALUETYPE: only enums have known scalar layout.
            if (!require(r.classFromType, "il2cpp_class_from_type", error) || !require(r.classIsEnum, "il2cpp_class_is_enum", error)
                || !require(r.enumBase, "il2cpp_class_enum_basetype", error)) return {};
            void *valueClass = r.classFromType(type);
            if (!valueClass || !r.classIsEnum(valueClass)) return fail(error, "IL2CPP_TYPE_UNSUPPORTED", "Only primitive, enum and string static fields are supported.");
            const void *base = r.enumBase(valueClass);
            if (!base) return fail(error, "IL2CPP_TYPE_UNSUPPORTED", "The enum underlying type is unavailable.");
            code = r.typeCode(base);
            if (code < 0x04 || code > 0x0b) return fail(error, "IL2CPP_TYPE_UNSUPPORTED", "The enum underlying type is unsupported.");
        }
        if (!((code >= 0x02 && code <= 0x0d) || code == 0x0e)) return fail(error, "IL2CPP_TYPE_UNSUPPORTED", "Only primitive, enum and string static fields are supported.");
        if (code == 0x0e && (!require(r.stringLength, "il2cpp_string_length", error) || !require(r.stringChars, "il2cpp_string_chars", error))) return {};
        uint64_t bytes = 0;
        r.staticFieldGet(selected, &bytes);
        std::ostringstream value;
        value.imbue(std::locale::classic());
        switch (code) {
        case 0x02: { uint8_t v; std::memcpy(&v, &bytes, sizeof(v)); value << (v ? "true" : "false"); break; }
        case 0x03: { uint16_t v; std::memcpy(&v, &bytes, sizeof(v)); value << v; break; }
        case 0x04: { int8_t v; std::memcpy(&v, &bytes, sizeof(v)); value << static_cast<int>(v); break; }
        case 0x05: { uint8_t v; std::memcpy(&v, &bytes, sizeof(v)); value << static_cast<unsigned>(v); break; }
        case 0x06: { int16_t v; std::memcpy(&v, &bytes, sizeof(v)); value << v; break; }
        case 0x07: { uint16_t v; std::memcpy(&v, &bytes, sizeof(v)); value << v; break; }
        case 0x08: { int32_t v; std::memcpy(&v, &bytes, sizeof(v)); value << v; break; }
        case 0x09: { uint32_t v; std::memcpy(&v, &bytes, sizeof(v)); value << v; break; }
        case 0x0a: { int64_t v; std::memcpy(&v, &bytes, sizeof(v)); value << '"' << v << '"'; break; }
        case 0x0b: value << '"' << bytes << '"'; break;
        case 0x0c: { float v; std::memcpy(&v, &bytes, sizeof(v)); if (!std::isfinite(v)) return fail(error, "IL2CPP_VALUE_UNSUPPORTED", "Non-finite floating-point values cannot be represented in JSON."); value << std::setprecision(std::numeric_limits<float>::max_digits10) << v; break; }
        case 0x0d: { double v; std::memcpy(&v, &bytes, sizeof(v)); if (!std::isfinite(v)) return fail(error, "IL2CPP_VALUE_UNSUPPORTED", "Non-finite floating-point values cannot be represented in JSON."); value << std::setprecision(std::numeric_limits<double>::max_digits10) << v; break; }
        case 0x0e: {
            void *object = nullptr;
            std::memcpy(&object, &bytes, sizeof(object));
            if (!object) { value << "null"; break; }
            const int32_t length = r.stringLength(object);
            const uint16_t *chars = r.stringChars(object);
            if (length < 0 || length > 4096 || (!chars && length)) return fail(error, "IL2CPP_VALUE_UNSUPPORTED", "Static string is invalid or exceeds 4096 characters.");
            const std::string text = utf8(chars, static_cast<size_t>(length));
            value << quoted(text.data(), text.size());
            break;
        }
        }
        return std::string("{\"name\":") + quoted(filter) + ",\"type\":" + r.typeString(type) + ",\"value\":" + value.str() + '}';
    }
    if (isRelationships) {
        if (!require(r.classParent, "il2cpp_class_get_parent", error) || !require(r.classInterfaces, "il2cpp_class_get_interfaces", error)
            || !require(r.classImage, "il2cpp_class_get_image", error) || !require(r.classType, "il2cpp_class_get_type", error)
            || !require(r.classIsEnum, "il2cpp_class_is_enum", error) || !require(r.classIsGeneric, "il2cpp_class_is_generic", error)
            || !require(r.classIsInflated, "il2cpp_class_is_inflated", error) || !require(r.classIsValueType, "il2cpp_class_is_valuetype", error)
            || !require(r.typeName, "il2cpp_type_get_name", error) || !require(r.freeRuntime, "il2cpp_free", error)) return {};
        auto describe = [&](void *value) {
            const void *image = r.classImage(value);
            return classJson(r, {value, image ? r.imageName(image) : nullptr});
        };
        void *parent = r.classParent(klass);
        void *cursor = nullptr, *interfaceClass = nullptr;
        std::vector<std::string> interfaces;
        while ((interfaceClass = r.classInterfaces(klass, &cursor))) interfaces.push_back(describe(interfaceClass));
        std::ostringstream out;
        out << "{\"class\":" << classJson(r, classes[0]) << ",\"type\":" << r.typeString(r.classType(klass))
            << ",\"parent\":" << (parent ? describe(parent) : "null")
            << ",\"interfaces\":" << page(interfaces, offset, limit)
            << ",\"enum\":" << (r.classIsEnum(klass) ? "true" : "false")
            << ",\"valueType\":" << (r.classIsValueType(klass) ? "true" : "false")
            << ",\"generic\":" << (r.classIsGeneric(klass) ? "true" : "false")
            << ",\"inflated\":" << (r.classIsInflated(klass) ? "true" : "false") << '}';
        return out.str();
    }
    if (isEnumValues) {
        if (!require(r.classIsEnum, "il2cpp_class_is_enum", error) || !require(r.enumBase, "il2cpp_class_enum_basetype", error)
            || !require(r.typeCode, "il2cpp_type_get_type", error) || !require(r.classFields, "il2cpp_class_get_fields", error)
            || !require(r.fieldName, "il2cpp_field_get_name", error) || !require(r.fieldFlags, "il2cpp_field_get_flags", error)
            || !require(r.staticFieldGet, "il2cpp_field_static_get_value", error) || !require(r.typeName, "il2cpp_type_get_name", error)
            || !require(r.freeRuntime, "il2cpp_free", error)) return {};
        if (!r.classIsEnum(klass)) return fail(error, "IL2CPP_NOT_ENUM", "The requested class is not an enum.");
        const void *base = r.enumBase(klass);
        if (!base) return fail(error, "IL2CPP_TYPE_UNSUPPORTED", "The enum underlying type is unavailable.");
        const int code = r.typeCode(base);
        if (code < 0x04 || code > 0x0b) return fail(error, "IL2CPP_TYPE_UNSUPPORTED", "The enum underlying type is unsupported.");
        void *cursor = nullptr, *field = nullptr;
        std::vector<std::string> items;
        while ((field = r.classFields(klass, &cursor))) {
            const char *fieldName = r.fieldName(field);
            const uint32_t flags = r.fieldFlags(field);
            if (!fieldName || !matches(fieldName, filter) || (flags & 0x50) != 0x50) continue;
            uint64_t bytes = 0;
            r.staticFieldGet(field, &bytes);
            std::ostringstream value;
            switch (code) {
            case 0x04: { int8_t v; std::memcpy(&v, &bytes, sizeof(v)); value << static_cast<int>(v); break; }
            case 0x05: { uint8_t v; std::memcpy(&v, &bytes, sizeof(v)); value << static_cast<unsigned>(v); break; }
            case 0x06: { int16_t v; std::memcpy(&v, &bytes, sizeof(v)); value << v; break; }
            case 0x07: { uint16_t v; std::memcpy(&v, &bytes, sizeof(v)); value << v; break; }
            case 0x08: { int32_t v; std::memcpy(&v, &bytes, sizeof(v)); value << v; break; }
            case 0x09: { uint32_t v; std::memcpy(&v, &bytes, sizeof(v)); value << v; break; }
            case 0x0a: { int64_t v; std::memcpy(&v, &bytes, sizeof(v)); value << '"' << v << '"'; break; }
            case 0x0b: value << '"' << bytes << '"'; break;
            }
            items.push_back(std::string("{\"name\":") + quoted(fieldName) + ",\"value\":" + value.str() + '}');
        }
        return std::string("{\"underlyingType\":") + r.typeString(base) + ",\"values\":" + page(items, offset, limit) + '}';
    }
    void *iter = nullptr;
    void *member = nullptr;
    std::vector<std::string> items;
    if (isFields) {
        if (!require(r.classFields, "il2cpp_class_get_fields", error) || !require(r.fieldName, "il2cpp_field_get_name", error)
            || !require(r.fieldType, "il2cpp_field_get_type", error) || !require(r.fieldFlags, "il2cpp_field_get_flags", error)
            || !require(r.typeName, "il2cpp_type_get_name", error) || !require(r.freeRuntime, "il2cpp_free", error)) return {};
        while ((member = r.classFields(klass, &iter))) {
            const char *memberName = r.fieldName(member);
            if (!memberName || !matches(memberName, filter)) continue;
            const uint32_t flags = r.fieldFlags(member);
            std::ostringstream out;
            out << "{\"name\":" << quoted(memberName) << ",\"type\":" << r.typeString(r.fieldType(member))
                << ",\"static\":" << ((flags & 0x10) ? "true" : "false") << ",\"flags\":" << flags << '}';
            items.push_back(out.str());
        }
    } else if (isMethods) {
        if (!require(r.classMethods, "il2cpp_class_get_methods", error) || !require(r.methodName, "il2cpp_method_get_name", error)
            || !require(r.methodReturn, "il2cpp_method_get_return_type", error) || !require(r.methodFlags, "il2cpp_method_get_flags", error)
            || !require(r.methodCount, "il2cpp_method_get_param_count", error) || !require(r.methodParam, "il2cpp_method_get_param", error)
            || !require(r.typeName, "il2cpp_type_get_name", error) || !require(r.freeRuntime, "il2cpp_free", error)) return {};
        while ((member = r.classMethods(klass, &iter))) {
            const char *memberName = r.methodName(member);
            if (!memberName || !matches(memberName, filter)) continue;
            uint32_t implementationFlags = 0;
            const uint32_t flags = r.methodFlags(member, &implementationFlags);
            const uint32_t count = r.methodCount(member);
            std::ostringstream out;
            out << "{\"name\":" << quoted(memberName) << ",\"returnType\":" << r.typeString(r.methodReturn(member))
                << ",\"static\":" << ((flags & 0x10) ? "true" : "false") << ",\"flags\":" << flags << ",\"implementationFlags\":" << implementationFlags << ",\"parameters\":[";
            for (uint32_t i = 0; i < count; ++i) { if (i) out << ','; out << r.typeString(r.methodParam(member, i)); }
            out << "]}";
            items.push_back(out.str());
        }
    } else {
        if (!require(r.classProperties, "il2cpp_class_get_properties", error) || !require(r.propertyName, "il2cpp_property_get_name", error)
            || !require(r.propertyGetter, "il2cpp_property_get_get_method", error) || !require(r.propertySetter, "il2cpp_property_get_set_method", error)
            || !require(r.methodReturn, "il2cpp_method_get_return_type", error) || !require(r.typeName, "il2cpp_type_get_name", error)
            || !require(r.freeRuntime, "il2cpp_free", error)) return {};
        while ((member = r.classProperties(klass, &iter))) {
            const char *memberName = r.propertyName(member);
            if (!memberName || !matches(memberName, filter)) continue;
            const void *getter = r.propertyGetter(member);
            const void *setter = r.propertySetter(member);
            std::ostringstream out;
            out << "{\"name\":" << quoted(memberName) << ",\"type\":" << (getter ? r.typeString(r.methodReturn(const_cast<void *>(getter))) : "null")
                << ",\"readable\":" << (getter ? "true" : "false") << ",\"writable\":" << (setter ? "true" : "false") << '}';
            items.push_back(out.str());
        }
    }
    return page(items, offset, limit);
}
}

BRIDGE_EXPORT uint32_t organizer_il2cpp_bridge_version() { return 1; }

BRIDGE_EXPORT int organizer_il2cpp_query(const char *operation, const char *assembly, const char *namespaze, const char *className, const char *filter, uint32_t offset, uint32_t limit, char **output, size_t *outputSize) {
    if (!output || !outputSize) return 2;
    *output = nullptr;
    *outputSize = 0;
    int status = 0;
    std::string result;
    try {
        Failure error;
        if (!limit || limit > 500) error.set("INVALID_ARGUMENT", "Limit must be between 1 and 500.");
        else result = execute(operation, assembly, namespaze, className, filter, offset, limit, error);
        if (!error.code.empty()) {
            status = 1;
            result = std::string("{\"code\":") + quoted(error.code.c_str()) + ",\"message\":" + quoted(error.message.c_str()) + '}';
        }
    } catch (const std::exception &error) {
        status = 1;
        result = std::string("{\"code\":\"IL2CPP_INTERNAL_ERROR\",\"message\":") + quoted(error.what()) + '}';
    } catch (...) {
        status = 1;
        result = "{\"code\":\"IL2CPP_INTERNAL_ERROR\",\"message\":\"Unknown native error.\"}";
    }
    *output = static_cast<char *>(std::malloc(result.size() + 1));
    if (!*output) return 2;
    std::memcpy(*output, result.c_str(), result.size() + 1);
    *outputSize = result.size();
    return status;
}

BRIDGE_EXPORT void organizer_il2cpp_free(void *value) { std::free(value); }