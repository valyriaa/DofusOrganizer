#include <cassert>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <string>

extern "C" int organizer_il2cpp_query(const char *, const char *, const char *, const char *, const char *, uint32_t, uint32_t, char **, size_t *);
extern "C" void organizer_il2cpp_free(void *);
extern "C" uint32_t organizer_il2cpp_bridge_version();

namespace {
int domain, assembly, image, classes[2], methods[2], types[2], thread;
int unityAssembly, unityImage, unityClass, unityMethod, unityType, mockString, mockException;
int enumFields[2];
int attaches = 0, detaches = 0;
bool alreadyAttached = false, domainReady = true, missingDetach = false;
bool exposeInvoke = true, getterPresent = true, getterRaises = false, getterReturnsNull = false;
bool legacyPresent = false, wrongReturnType = false, exposeIcall = true;
bool instanceField = false, threadStatic = false, objectField = false, stringField = false, embeddedNul = false;
int invoked = 0, legacyCalls = 0;
const uint16_t versionText[] = {'6', '0', '0', '0', '.', '2', '.', '1', '0', 'f', '1'};
const uint16_t embeddedText[] = {'x', 0, 'y'};
void *domainGet() { return domainReady ? &domain : nullptr; }
void *current() { return alreadyAttached ? &thread : nullptr; }
void *attach(void *value) { assert(value == &domain); ++attaches; return &thread; }
void detach(void *value) { assert(value == &thread); ++detaches; }
const void **assemblies(const void *, size_t *count) { static const void *all[] = {&assembly, &unityAssembly}; *count = 2; return all; }
const void *assemblyImage(const void *value) { return value == &unityAssembly ? &unityImage : &image; }
const char *imageName(const void *value) { return value == &unityImage ? "UnityEngine.CoreModule.dll" : "Test.dll"; }
size_t classCount(const void *value) { return value == &unityImage ? 1 : 2; }
void *imageClass(const void *value, size_t index) { return value == &unityImage ? static_cast<void *>(&unityClass) : static_cast<void *>(&classes[index]); }
const char *className(void *klass) { return klass == &unityClass ? "Application" : "Widget"; }
const char *classNamespace(void *klass) { return klass == &unityClass ? "UnityEngine" : klass == &classes[0] ? "" : "Example"; }
void *classParent(void *klass) { return klass == &classes[1] ? &classes[0] : nullptr; }
void *classInterfaces(void *klass, void **iter) {
    if (klass != &classes[1] || *iter) return nullptr;
    *iter = reinterpret_cast<void *>(1);
    return &unityClass;
}
const void *classImage(void *klass) { return klass == &unityClass ? &unityImage : &image; }
const void *classType(void *klass) { return klass == &classes[1] ? &types[1] : &types[0]; }
bool classIsEnum(const void *klass) { return klass == &classes[1]; }
bool classIsGeneric(const void *) { return false; }
bool classIsInflated(const void *) { return false; }
bool classIsValueType(const void *klass) { return klass == &classes[1]; }
int typeCode(const void *type) { assert(type == &types[1]); return objectField ? 0x12 : stringField ? 0x0e : 0x0a; }
void *classFields(void *klass, void **iter) {
    const size_t index = reinterpret_cast<size_t>(*iter);
    if (klass != &classes[1] || index >= 2) return nullptr;
    *iter = reinterpret_cast<void *>(index + 1);
    return &enumFields[index];
}
const char *fieldName(void *field) { return field == &enumFields[0] ? "Minimum" : "Maximum"; }
const void *fieldType(void *) { return &types[1]; }
uint32_t fieldFlags(void *) { return instanceField ? 0 : threadStatic ? 0x10 : 0x50; }
size_t fieldOffset(void *) { return threadStatic ? static_cast<size_t>(-1) : 0; }
void staticFieldGet(void *field, void *output) {
    if (stringField) { void *value = &mockString; std::memcpy(output, &value, sizeof(value)); return; }
    const int64_t value = field == &enumFields[0] ? INT64_MIN : INT64_MAX;
    std::memcpy(output, &value, sizeof(value));
}
void *classMethods(void *klass, void **iter) {
    size_t index = reinterpret_cast<size_t>(*iter);
    if (klass == &unityClass) {
        if (index || !getterPresent) return nullptr;
        *iter = reinterpret_cast<void *>(1);
        return &unityMethod;
    }
    if (index >= 2) return nullptr;
    *iter = reinterpret_cast<void *>(index + 1);
    return &methods[index];
}
const char *methodName(void *method) { return method == &unityMethod ? "get_unityVersion" : "Run"; }
const void *methodReturn(void *method) { return method == &unityMethod && !wrongReturnType ? &unityType : &types[0]; }
uint32_t methodFlags(const void *, uint32_t *implementation) { assert(implementation); *implementation = 3; return 0x10; }
uint32_t methodCount(const void *method) { return method == &methods[0] || method == &unityMethod ? 0 : 1; }
const void *methodParam(const void *, uint32_t) { return &types[1]; }
char *typeName(const void *type) { const char *name = type == &unityType ? "System.String" : type == &types[0] ? "System.Void" : "System.Int64"; char *result = static_cast<char *>(std::malloc(std::strlen(name) + 1)); std::strcpy(result, name); return result; }
void freeRuntime(void *value) { std::free(value); }
void *runtimeInvoke(const void *method, void *object, void **parameters, void **exception) {
    assert(method == &unityMethod && !object && !parameters && exception);
    ++invoked;
    *exception = getterRaises ? &mockException : nullptr;
    return getterRaises || getterReturnsNull ? nullptr : &mockString;
}
void *legacyVersion() { ++legacyCalls; return &mockString; }
void *resolveIcall(const char *name) {
    assert(!std::strcmp(name, "UnityEngine.Application::get_unityVersion"));
    return legacyPresent ? reinterpret_cast<void *>(legacyVersion) : nullptr;
}
int32_t stringLength(void *value) { assert(value == &mockString); return embeddedNul ? 3 : sizeof(versionText) / sizeof(versionText[0]); }
const uint16_t *stringChars(void *value) { assert(value == &mockString); return embeddedNul ? embeddedText : versionText; }

std::string query(const char *op, const char *assemblyName = nullptr, const char *ns = nullptr, const char *name = nullptr, uint32_t offset = 0, uint32_t limit = 100, int expected = 0, const char *filter = nullptr) {
    char *output = nullptr;
    size_t size = 0;
    assert(organizer_il2cpp_query(op, assemblyName, ns, name, filter, offset, limit, &output, &size) == expected);
    assert(output && size == std::strlen(output));
    std::string result(output, size);
    organizer_il2cpp_free(output);
    return result;
}
}

extern "C" void *organizer_il2cpp_test_resolve(const char *name) {
#define EXPORT(symbol, function) if (!std::strcmp(name, symbol)) return reinterpret_cast<void *>(function)
    EXPORT("il2cpp_domain_get", domainGet);
    EXPORT("il2cpp_thread_current", current);
    EXPORT("il2cpp_thread_attach", attach);
    if (!missingDetach) { EXPORT("il2cpp_thread_detach", detach); }
    EXPORT("il2cpp_domain_get_assemblies", assemblies);
    EXPORT("il2cpp_assembly_get_image", assemblyImage);
    EXPORT("il2cpp_image_get_name", imageName);
    EXPORT("il2cpp_image_get_class_count", classCount);
    EXPORT("il2cpp_image_get_class", imageClass);
    EXPORT("il2cpp_class_get_name", className);
    EXPORT("il2cpp_class_get_namespace", classNamespace);
    EXPORT("il2cpp_class_get_parent", classParent);
    EXPORT("il2cpp_class_get_interfaces", classInterfaces);
    EXPORT("il2cpp_class_get_image", classImage);
    EXPORT("il2cpp_class_get_type", classType);
    EXPORT("il2cpp_class_enum_basetype", classType);
    EXPORT("il2cpp_class_is_enum", classIsEnum);
    EXPORT("il2cpp_class_is_generic", classIsGeneric);
    EXPORT("il2cpp_class_is_inflated", classIsInflated);
    EXPORT("il2cpp_class_is_valuetype", classIsValueType);
    EXPORT("il2cpp_type_get_type", typeCode);
    EXPORT("il2cpp_class_get_fields", classFields);
    EXPORT("il2cpp_field_get_name", fieldName);
    EXPORT("il2cpp_field_get_type", fieldType);
    EXPORT("il2cpp_field_get_flags", fieldFlags);
    EXPORT("il2cpp_field_get_offset", fieldOffset);
    EXPORT("il2cpp_field_static_get_value", staticFieldGet);
    EXPORT("il2cpp_class_get_methods", classMethods);
    EXPORT("il2cpp_method_get_name", methodName);
    EXPORT("il2cpp_method_get_return_type", methodReturn);
    EXPORT("il2cpp_method_get_flags", methodFlags);
    EXPORT("il2cpp_method_get_param_count", methodCount);
    EXPORT("il2cpp_method_get_param", methodParam);
    EXPORT("il2cpp_type_get_name", typeName);
    EXPORT("il2cpp_free", freeRuntime);
    if (exposeInvoke) { EXPORT("il2cpp_runtime_invoke", runtimeInvoke); }
    if (exposeIcall) { EXPORT("il2cpp_resolve_icall", resolveIcall); }
    EXPORT("il2cpp_string_length", stringLength);
    EXPORT("il2cpp_string_chars", stringChars);
#undef EXPORT
    return nullptr;
}

int main() {
    assert(organizer_il2cpp_bridge_version() == 1);
    assert(query("status").find("\"available\":true") != std::string::npos);
    assert(query("classes", "Test.dll", nullptr, "Widget", 0, 1).find("\"nextOffset\":1") != std::string::npos);
    assert(attaches == 1 && detaches == 1);
    assert(query("class", "Test.dll", nullptr, "Widget", 0, 100, 1).find("IL2CPP_CLASS_AMBIGUOUS") != std::string::npos);
    assert(query("class", "Test.dll", "", "Widget").find("\"namespace\":\"\"") != std::string::npos);
    const std::string result = query("methods", "Test.dll", "Example", "Widget");
    assert(result.find("\"parameters\":[]") != std::string::npos);
    assert(result.find("\"parameters\":[\"System.Int64\"]") != std::string::npos);
    assert(result.find("\"implementationFlags\":3") != std::string::npos);
    const std::string relationships = query("relationships", "Test.dll", "Example", "Widget");
    assert(relationships.find("\"parent\":{\"assembly\":\"Test.dll\",\"namespace\":\"\",\"name\":\"Widget\"}") != std::string::npos);
    assert(relationships.find("\"name\":\"Application\"") != std::string::npos);
    assert(relationships.find("\"enum\":true") != std::string::npos);
    const std::string enumValues = query("enumValues", "Test.dll", "Example", "Widget");
    assert(enumValues.find("\"underlyingType\":\"System.Int64\"") != std::string::npos);
    assert(enumValues.find("\"value\":\"-9223372036854775808\"") != std::string::npos);
    assert(enumValues.find("\"value\":\"9223372036854775807\"") != std::string::npos);
    const std::string enumPage = query("enumValues", "Test.dll", "Example", "Widget", 1, 1);
    assert(enumPage.find("\"name\":\"Maximum\"") != std::string::npos);
    assert(enumPage.find("\"name\":\"Minimum\"") == std::string::npos);
    assert(enumPage.find("\"total\":2") != std::string::npos);
    assert(query("enumValues", "Test.dll", "", "Widget", 0, 100, 1).find("IL2CPP_NOT_ENUM") != std::string::npos);
    assert(query("staticField", "Test.dll", "Example", "Widget", 0, 100, 0, "Minimum").find("\"value\":\"-9223372036854775808\"") != std::string::npos);
    assert(query("staticField", "Test.dll", "Example", "Widget", 0, 100, 1, "Missing").find("IL2CPP_FIELD_NOT_FOUND") != std::string::npos);
    instanceField = true;
    assert(query("staticField", "Test.dll", "Example", "Widget", 0, 100, 1, "Minimum").find("IL2CPP_FIELD_NOT_STATIC") != std::string::npos);
    instanceField = false;
    threadStatic = true;
    assert(query("staticField", "Test.dll", "Example", "Widget", 0, 100, 1, "Minimum").find("IL2CPP_THREAD_STATIC_UNSUPPORTED") != std::string::npos);
    threadStatic = false;
    objectField = true;
    assert(query("staticField", "Test.dll", "Example", "Widget", 0, 100, 1, "Minimum").find("IL2CPP_TYPE_UNSUPPORTED") != std::string::npos);
    objectField = false;
    stringField = true;
    assert(query("staticField", "Test.dll", "Example", "Widget", 0, 100, 0, "Minimum").find("\"value\":\"6000.2.10f1\"") != std::string::npos);
    embeddedNul = true;
    assert(query("staticField", "Test.dll", "Example", "Widget", 0, 100, 0, "Minimum").find("\"value\":\"x\\u0000y\"") != std::string::npos);
    embeddedNul = false;
    stringField = false;
    legacyPresent = true;
    assert(query("unityVersion") == "{\"version\":\"6000.2.10f1\"}");
    assert(invoked == 1 && legacyCalls == 0);
    exposeIcall = false;
    assert(query("status").find("\"runtimeVersion\":true") != std::string::npos);
    assert(query("unityVersion") == "{\"version\":\"6000.2.10f1\"}");
    exposeIcall = true;
    getterRaises = true;
    const int beforeFailureAttach = attaches, beforeFailureDetach = detaches;
    assert(query("unityVersion", nullptr, nullptr, nullptr, 0, 100, 1).find("IL2CPP_CALL_FAILED") != std::string::npos);
    assert(attaches == beforeFailureAttach + 1 && detaches == beforeFailureDetach + 1);
    getterRaises = false;
    getterReturnsNull = true;
    assert(query("unityVersion", nullptr, nullptr, nullptr, 0, 100, 1).find("IL2CPP_CALL_FAILED") != std::string::npos);
    getterReturnsNull = false;
    getterPresent = false;
    legacyPresent = false;
    assert(query("unityVersion", nullptr, nullptr, nullptr, 0, 100, 1).find("IL2CPP_METHOD_NOT_FOUND") != std::string::npos);
    legacyPresent = true;
    assert(query("unityVersion") == "{\"version\":\"6000.2.10f1\"}");
    assert(legacyCalls == 1);
    getterPresent = true;
    wrongReturnType = true;
    assert(query("unityVersion") == "{\"version\":\"6000.2.10f1\"}");
    assert(legacyCalls == 2);
    wrongReturnType = false;
    exposeInvoke = false;
    assert(query("unityVersion") == "{\"version\":\"6000.2.10f1\"}");
    assert(legacyCalls == 3);
    exposeIcall = false;
    assert(query("status").find("\"runtimeVersion\":false") != std::string::npos);
    assert(query("unityVersion", nullptr, nullptr, nullptr, 0, 100, 1).find("IL2CPP_EXPORT_MISSING") != std::string::npos);
    exposeIcall = true;
    exposeInvoke = true;
    const int missingClassAttach = attaches, missingClassDetach = detaches;
    assert(query("class", "Test.dll", "Example", "Missing", 0, 100, 1).find("IL2CPP_CLASS_NOT_FOUND") != std::string::npos);
    assert(attaches == missingClassAttach + 1 && detaches == missingClassDetach + 1);
    alreadyAttached = true;
    const int previousAttaches = attaches, previousDetaches = detaches;
    query("assemblies");
    assert(attaches == previousAttaches && detaches == previousDetaches);
    missingDetach = true;
    assert(query("assemblies", nullptr, nullptr, nullptr, 0, 100, 1).find("IL2CPP_EXPORT_MISSING") != std::string::npos);
    domainReady = false;
    assert(query("status").find("\"available\":false") != std::string::npos);
    assert(query("assemblies", nullptr, nullptr, nullptr, 0, 100, 1).find("IL2CPP_NOT_READY") != std::string::npos);
    assert(query("assemblies", nullptr, nullptr, nullptr, 0, 0, 1).find("INVALID_ARGUMENT") != std::string::npos);
}
