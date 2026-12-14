package com.atlassian.labs.restbrowser.inspect;

import java.io.ByteArrayInputStream;
import java.io.DataInputStream;
import java.io.IOException;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Queue;
import java.util.Set;
import java.util.TreeSet;
import java.util.regex.Pattern;

/**
 * Pure-JDK classfile metadata and constant-pool reference analyzer.
 * <p>
 * Reads JVMS classfile headers, inspects referenced classes, type hierarchies, string/UTF-8 constants, and
 * method call references strictly from compiled bytecode constant pools without loading target classes.
 */
public final class ClassFileInspector {

    public static final Pattern SAFE_CLASS_NAME = Pattern.compile("^[A-Za-z0-9_.$]{1,300}$");
    private static final int MAX_RECURSIVE_INNERS = 64;
    private static final int ACC_INTERFACE = 0x0200;
    private static final int ACC_ABSTRACT = 0x0400;
    private static final int ACC_ANNOTATION = 0x2000;
    private static final int ACC_ENUM = 0x4000;
    private static final Set<String> JVMS_ATTRIBUTES = Set.of(
            "Code", "ConstantValue", "Deprecated", "Exceptions", "InnerClasses", "EnclosingMethod",
            "Synthetic", "Signature", "SourceFile", "SourceDebugExtension", "LineNumberTable",
            "LocalVariableTable", "LocalVariableTypeTable", "RuntimeVisibleAnnotations",
            "RuntimeInvisibleAnnotations", "RuntimeVisibleParameterAnnotations",
            "RuntimeInvisibleParameterAnnotations", "RuntimeVisibleTypeAnnotations",
            "RuntimeInvisibleTypeAnnotations", "AnnotationDefault", "BootstrapMethods",
            "MethodParameters", "Module", "ModulePackages", "ModuleMainClass", "NestHost",
            "NestMembers", "Record", "PermittedSubclasses", "StackMapTable", "<init>", "<clinit>");

    public record BytecodeVersion(int major, int minor, String label) {
    }

    public record ClassHierarchy(String name, String superName, List<String> interfaces, int accessFlags) {
        public boolean isInterface() {
            return (accessFlags & ACC_INTERFACE) != 0;
        }

        public boolean isAbstract() {
            return (accessFlags & ACC_ABSTRACT) != 0;
        }

        public boolean isEnum() {
            return (accessFlags & ACC_ENUM) != 0;
        }

        public boolean isAnnotation() {
            return (accessFlags & ACC_ANNOTATION) != 0;
        }
    }

    public record StringConstant(String value, String kind) {
    }

    /** atlassian-event's listener annotation, Spring's, and the legacy listener interface. */
    public static final String ATLASSIAN_EVENT_LISTENER = "com.atlassian.event.api.EventListener";
    public static final String SPRING_EVENT_LISTENER = "org.springframework.context.event.EventListener";
    public static final String LEGACY_EVENT_LISTENER = "com.atlassian.event.EventListener";

    /**
     * A method annotated as an event listener: its one parameter is the event type it receives ({@code via} is
     * {@code atlassian-event} or {@code spring}).
     */
    public record ListenerMethod(String name, String descriptor, String eventType, String via) {
    }

    /**
     * A class's listener methods, whether it implements the legacy listener interface directly, and then the classes
     * its code loads as class literals ({@code Foo.class}): a legacy listener names its events so, in
     * {@code getHandledEventClasses()}.
     */
    public record ListenerScan(List<ListenerMethod> methods, boolean legacy, Set<String> classLiterals) {
    }

    public record MethodRef(String owner, String name, String descriptor, boolean interfaceMethod) {
    }

    public record MethodOutline(String name, String descriptor, String signature, int accessFlags,
                                int startLine, int endLine) {
    }

    private ClassFileInspector() {
    }

    /** Normalizes a bundle archive class entry path to a dotted FQCN, or returns {@code null} if non-class/unsafe. */
    public static String bundlePathToClassName(String rawPath) {
        if (rawPath == null || !rawPath.endsWith(".class")) {
            return null;
        }
        String path = rawPath.startsWith("/") ? rawPath.substring(1) : rawPath;
        if (path.startsWith("WEB-INF/classes/")) {
            path = path.substring("WEB-INF/classes/".length());
        }
        if (path.startsWith("META-INF/")
                || path.contains("..")
                || path.endsWith("module-info.class")
                || path.endsWith("package-info.class")) {
            return null;
        }
        String fqcn = path.substring(0, path.length() - ".class".length()).replace('/', '.');
        return !fqcn.contains("..") && !fqcn.startsWith(".") && !fqcn.endsWith(".")
                && SAFE_CLASS_NAME.matcher(fqcn).matches() ? fqcn : null;
    }

    public static BytecodeVersion readBytecodeVersion(byte[] classBytes) {
        if (classBytes == null || classBytes.length < 8) {
            return null;
        }
        try (DataInputStream in = new DataInputStream(new ByteArrayInputStream(classBytes))) {
            if (in.readInt() != 0xCAFEBABE) {
                return null;
            }
            int minor = in.readUnsignedShort();
            int major = in.readUnsignedShort();
            String javaVer = major >= 45
                    ? "Java " + (major == 45 ? "1.1" : major <= 52 ? "1." + (major - 44) : String.valueOf(major - 44))
                    : "v" + major;
            return new BytecodeVersion(major, minor, major + "." + minor + " (" + javaVer + ")");
        } catch (IOException e) {
            return null;
        }
    }

    /**
     * Collects referenced class names across {@code className} and recursively across its nested classes
     * ({@code Outer$Inner}, {@code Outer$Inner$Deep}, {@code Outer$Inner$1}, ...).
     */
    public static List<String> collectReferencedClasses(ClassLoader loader, String className, byte[] classBytes) {
        Set<String> all = new TreeSet<>(constantPoolClasses(classBytes));
        Set<String> scannedInners = new HashSet<>();
        Queue<String> innerQueue = new ArrayDeque<>();
        String outerPrefix = className + "$";
        for (String ref : all) {
            if (ref.startsWith(outerPrefix) && scannedInners.size() < MAX_RECURSIVE_INNERS && scannedInners.add(ref)) {
                innerQueue.add(ref);
            }
        }
        int scanned = 0;
        while (!innerQueue.isEmpty() && scanned < MAX_RECURSIVE_INNERS) {
            String inner = innerQueue.poll();
            scanned++;
            byte[] innerBytes = BytecodeReader.readWithFallback(loader, inner.replace('.', '/') + ".class");
            if (innerBytes == null) {
                continue;
            }
            Set<String> innerRefs = constantPoolClasses(innerBytes);
            all.addAll(innerRefs);
            for (String ref : innerRefs) {
                if (ref.startsWith(outerPrefix) && scannedInners.size() < MAX_RECURSIVE_INNERS && scannedInners.add(ref)) {
                    innerQueue.add(ref);
                }
            }
        }
        return List.copyOf(all);
    }

    /**
     * A class's transitive nested classes keyed by internal JVM name, at most {@value #MAX_RECURSIVE_INNERS};
     * {@code truncated} when it has more.
     */
    public record NestedClasses(Map<String, byte[]> classes, boolean truncated) {
    }

    public static final int MAX_NESTED_CLASSES = MAX_RECURSIVE_INNERS;

    /** Collects transitive nested inner-class bytecode entries keyed by internal JVM name (with bytes). */
    public static NestedClasses collectNestedClassBytes(ClassLoader loader, String className, byte[] classBytes) {
        Map<String, byte[]> nested = new LinkedHashMap<>();
        Set<String> missing = new HashSet<>();
        Queue<byte[]> toScan = new ArrayDeque<>();
        if (classBytes != null) {
            toScan.add(classBytes);
        }
        String prefix = className + "$";
        while (!toScan.isEmpty()) {
            byte[] bytes = toScan.poll();
            for (String ref : constantPoolClasses(bytes)) {
                if (!ref.startsWith(prefix)) {
                    continue;
                }
                String internal = ref.replace('.', '/');
                if (nested.containsKey(internal) || missing.contains(internal)) {
                    continue;
                }
                if (nested.size() >= MAX_RECURSIVE_INNERS) {
                    return new NestedClasses(nested, true);
                }
                byte[] innerBytes = BytecodeReader.readWithFallback(loader, internal + ".class");
                if (innerBytes != null) {
                    nested.put(internal, innerBytes);
                    toScan.add(innerBytes);
                } else {
                    missing.add(internal);
                }
            }
        }
        return new NestedClasses(nested, false);
    }

    private record RawMethodRef(boolean iface, int classIdx, int ntIdx) {
    }

    private record ConstantPool(int count, String[] utf8, boolean[] isStringLiteral, int[] classNameIdx,
                                int[] ntNameIdx, int[] ntDescIdx, List<Integer> classNameIndices,
                                List<Integer> descriptorOrSigIndices, List<RawMethodRef> methodRefs) {
        String utf8At(int idx) {
            return idx > 0 && idx < count ? utf8[idx] : null;
        }

        String classInternalAt(int cpClassIdx) {
            if (cpClassIdx <= 0 || cpClassIdx >= count) {
                return null;
            }
            return utf8At(classNameIdx[cpClassIdx]);
        }
    }

    private static ConstantPool readConstantPool(DataInputStream in) throws IOException {
        if (in.readInt() != 0xCAFEBABE) {
            return null;
        }
        in.readUnsignedShort(); // minor
        in.readUnsignedShort(); // major
        int count = in.readUnsignedShort();
        if (count < 1 || count > 65535) {
            return null;
        }
        String[] utf8 = new String[count];
        boolean[] isStringLiteral = new boolean[count];
        int[] classNameIdx = new int[count];
        int[] ntNameIdx = new int[count];
        int[] ntDescIdx = new int[count];
        List<Integer> classNameIndices = new ArrayList<>();
        List<Integer> descriptorOrSigIndices = new ArrayList<>();
        List<RawMethodRef> methodRefs = new ArrayList<>();
        for (int i = 1; i < count; i++) {
            int tag = in.readUnsignedByte();
            switch (tag) {
                case 1 -> utf8[i] = in.readUTF(); // CONSTANT_Utf8
                case 3, 4, 9, 17, 18 -> skipFully(in, 4); // Integer, Float, Fieldref, Dynamic, InvokeDynamic
                case 5, 6 -> { // Long, Double take 2 slots
                    skipFully(in, 8);
                    i++;
                }
                case 7 -> { // CONSTANT_Class
                    int idx = in.readUnsignedShort();
                    classNameIdx[i] = idx;
                    classNameIndices.add(idx);
                }
                case 8 -> { // CONSTANT_String
                    int strUtf8Idx = in.readUnsignedShort();
                    if (strUtf8Idx > 0 && strUtf8Idx < count) {
                        isStringLiteral[strUtf8Idx] = true;
                    }
                }
                case 10, 11 -> methodRefs.add(new RawMethodRef(tag == 11, in.readUnsignedShort(), in.readUnsignedShort()));
                case 12 -> { // CONSTANT_NameAndType
                    ntNameIdx[i] = in.readUnsignedShort();
                    ntDescIdx[i] = in.readUnsignedShort();
                    descriptorOrSigIndices.add(ntDescIdx[i]);
                }
                case 15 -> skipFully(in, 3); // CONSTANT_MethodHandle
                case 16 -> descriptorOrSigIndices.add(in.readUnsignedShort()); // CONSTANT_MethodType
                case 19, 20 -> skipFully(in, 2); // Module, Package
                default -> {
                    return null;
                }
            }
        }
        return new ConstantPool(count, utf8, isStringLiteral, classNameIdx, ntNameIdx, ntDescIdx,
                classNameIndices, descriptorOrSigIndices, methodRefs);
    }

    /**
     * Reads class access flags, superclass, and implemented interfaces from JVMS classfile headers without loading.
     */
    public static ClassHierarchy readHierarchy(byte[] classBytes) {
        if (classBytes == null || classBytes.length < 24) {
            return null;
        }
        try (DataInputStream in = new DataInputStream(new ByteArrayInputStream(classBytes))) {
            ConstantPool cp = readConstantPool(in);
            if (cp == null) {
                return null;
            }
            int accessFlags = in.readUnsignedShort();
            String name = ClassFileDescriptorParser.internalToFqcn(cp.classInternalAt(in.readUnsignedShort()));
            if (name == null) {
                return null;
            }
            int superIdx = in.readUnsignedShort();
            String superName = superIdx == 0 ? null : ClassFileDescriptorParser.internalToFqcn(cp.classInternalAt(superIdx));
            int ifaceCount = in.readUnsignedShort();
            List<String> ifaces = new ArrayList<>(Math.min(ifaceCount, 64));
            for (int i = 0; i < ifaceCount; i++) {
                String iface = ClassFileDescriptorParser.internalToFqcn(cp.classInternalAt(in.readUnsignedShort()));
                if (iface != null) {
                    ifaces.add(iface);
                }
            }
            return new ClassHierarchy(name, superName, List.copyOf(ifaces), accessFlags);
        } catch (IOException | RuntimeException e) {
            return null;
        }
    }

    /**
     * Extracts {@code CONSTANT_String} literals and, optionally, non-descriptor {@code CONSTANT_Utf8} entries from
     * bytecode (capturing annotations such as {@code @Path} and compile-time constants without decompiling).
     */
    public static List<StringConstant> extractStringConstants(byte[] classBytes, boolean includeUtf8) {
        if (classBytes == null || classBytes.length < 10) {
            return List.of();
        }
        try (DataInputStream in = new DataInputStream(new ByteArrayInputStream(classBytes))) {
            ConstantPool cp = readConstantPool(in);
            if (cp == null) {
                return List.of();
            }
            Map<String, String> found = new LinkedHashMap<>();
            for (int i = 1; i < cp.count(); i++) {
                if (cp.isStringLiteral()[i]) {
                    String s = cp.utf8()[i];
                    if (s != null && !s.isEmpty()) {
                        found.putIfAbsent(s, "string");
                    }
                }
            }
            if (includeUtf8) {
                for (int i = 1; i < cp.count(); i++) {
                    if (cp.isStringLiteral()[i]) {
                        continue;
                    }
                    String s = cp.utf8()[i];
                    if (s == null || s.length() < 2 || s.isBlank() || s.indexOf('\u0000') >= 0
                            || JVMS_ATTRIBUTES.contains(s)
                            || ClassFileDescriptorParser.looksLikeStrictJvmDescriptor(s)) {
                        continue;
                    }
                    found.putIfAbsent(s, "utf8");
                }
            }
            List<StringConstant> list = new ArrayList<>(found.size());
            found.forEach((v, k) -> list.add(new StringConstant(v, k)));
            return List.copyOf(list);
        } catch (IOException | RuntimeException e) {
            return List.of();
        }
    }

    /** Extracts deduplicated {@code Methodref} and {@code InterfaceMethodref} constant-pool entries. */
    public static List<MethodRef> extractMethodRefs(byte[] classBytes) {
        if (classBytes == null || classBytes.length < 10) {
            return List.of();
        }
        try (DataInputStream in = new DataInputStream(new ByteArrayInputStream(classBytes))) {
            ConstantPool cp = readConstantPool(in);
            if (cp == null) {
                return List.of();
            }
            Set<MethodRef> refs = new LinkedHashSet<>();
            for (RawMethodRef raw : cp.methodRefs()) {
                String owner = ClassFileDescriptorParser.internalToFqcn(cp.classInternalAt(raw.classIdx()));
                if (owner == null || raw.ntIdx() <= 0 || raw.ntIdx() >= cp.count()) {
                    continue;
                }
                String name = cp.utf8At(cp.ntNameIdx()[raw.ntIdx()]);
                String desc = cp.utf8At(cp.ntDescIdx()[raw.ntIdx()]);
                if (name != null && !name.isEmpty() && desc != null) {
                    refs.add(new MethodRef(owner, name, desc, raw.iface()));
                }
            }
        return List.copyOf(refs);
        } catch (IOException | RuntimeException e) {
            return List.of();
        }
    }

    /**
     * Parses declared non-synthetic methods and bytecode {@code LineNumberTable} ranges without loading classes.
     */
    public static List<MethodOutline> readMethodOutlines(byte[] classBytes) {
        ParsedMembers parsed = parseMembers(classBytes, false);
        if (parsed == null) {
            return List.of();
        }
        List<MethodOutline> list = new ArrayList<>(parsed.outlines);
        list.sort((a, b) -> {
            int la = a.startLine() > 0 ? a.startLine() : Integer.MAX_VALUE;
            int lb = b.startLine() > 0 ? b.startLine() : Integer.MAX_VALUE;
            int cmp = Integer.compare(la, lb);
            if (cmp != 0) {
                return cmp;
            }
            cmp = a.name().compareTo(b.name());
            return cmp != 0 ? cmp : a.descriptor().compareTo(b.descriptor());
        });
        return List.copyOf(list);
    }

    /**
     * Classifies direct classfile references into {@code extends}, {@code implements}, {@code field}, and
     * {@code signature} roles from JVMS class, field, and method sections.
     */
    public static Map<String, Set<String>> readTypedReferences(byte[] classBytes) {
        ParsedMembers parsed = parseMembers(classBytes, true);
        if (parsed == null) {
            return Map.of();
        }
        return parsed.typedRefs;
    }

    /**
     * Returns each referenced class (including nested inner classes) mapped to its edge kinds
     * ({@code extends}, {@code implements}, {@code field}, {@code signature}, {@code body}).
     */
    public static Map<String, List<String>> collectTypedReferences(ClassLoader loader, String className, byte[] classBytes) {
        Map<String, Set<String>> structural = readTypedReferences(classBytes);
        List<String> allRefs = collectReferencedClasses(loader, className, classBytes);
        Map<String, List<String>> merged = new LinkedHashMap<>();
        for (String ref : allRefs) {
            Set<String> kinds = structural.get(ref);
            merged.put(ref, kinds != null && !kinds.isEmpty() ? List.copyOf(kinds) : List.of("body"));
        }
        return merged;
    }

    private record ParsedMembers(List<MethodOutline> outlines, Map<String, Set<String>> typedRefs) {
    }

    private static ParsedMembers parseMembers(byte[] classBytes, boolean collectTyped) {
        if (classBytes == null || classBytes.length < 24) {
            return null;
        }
        try (DataInputStream in = new DataInputStream(new ByteArrayInputStream(classBytes))) {
            ConstantPool cp = readConstantPool(in);
            if (cp == null) {
                return null;
            }
            Map<String, Set<String>> typed = collectTyped ? new LinkedHashMap<>() : Map.of();
            in.readUnsignedShort(); // access_flags
            String selfFqcn = ClassFileDescriptorParser.internalToFqcn(cp.classInternalAt(in.readUnsignedShort()));
            int superIdx = in.readUnsignedShort();
            if (collectTyped && superIdx > 0) {
                String sup = ClassFileDescriptorParser.internalToFqcn(cp.classInternalAt(superIdx));
                if (sup != null && !"java.lang.Object".equals(sup)) {
                    typed.computeIfAbsent(sup, k -> new LinkedHashSet<>()).add("extends");
                }
            }
            int ifaceCount = in.readUnsignedShort();
            for (int i = 0; i < ifaceCount; i++) {
                String iface = ClassFileDescriptorParser.internalToFqcn(cp.classInternalAt(in.readUnsignedShort()));
                if (collectTyped && iface != null) {
                    typed.computeIfAbsent(iface, k -> new LinkedHashSet<>()).add("implements");
                }
            }

            // fields[]
            int fieldCount = in.readUnsignedShort();
            for (int i = 0; i < fieldCount; i++) {
                in.readUnsignedShort(); // access_flags
                in.readUnsignedShort(); // name_index
                String fDesc = cp.utf8At(in.readUnsignedShort());
                if (collectTyped && fDesc != null) {
                    ClassFileDescriptorParser.addTypedFromDescriptor(fDesc, "field", typed);
                }
                int fAttrCount = in.readUnsignedShort();
                for (int a = 0; a < fAttrCount; a++) {
                    String attrName = cp.utf8At(in.readUnsignedShort());
                    int attrLen = in.readInt();
                    if (attrLen < 0) {
                        return null;
                    }
                    if (collectTyped && "Signature".equals(attrName) && attrLen == 2) {
                        String sig = cp.utf8At(in.readUnsignedShort());
                        if (sig != null) {
                            ClassFileDescriptorParser.addTypedFromDescriptor(sig, "field", typed);
                        }
                    } else {
                        skipFully(in, attrLen);
                    }
                }
            }

            // methods[]
            int methodCount = in.readUnsignedShort();
            List<MethodOutline> outlines = new ArrayList<>(Math.min(methodCount, 128));
            for (int i = 0; i < methodCount; i++) {
                int mAccess = in.readUnsignedShort();
                String mName = cp.utf8At(in.readUnsignedShort());
                String mDesc = cp.utf8At(in.readUnsignedShort());
                if (collectTyped && mDesc != null) {
                    ClassFileDescriptorParser.addTypedFromDescriptor(mDesc, "signature", typed);
                }
                int minLine = Integer.MAX_VALUE;
                int maxLine = 0;
                int mAttrCount = in.readUnsignedShort();
                for (int a = 0; a < mAttrCount; a++) {
                    String attrName = cp.utf8At(in.readUnsignedShort());
                    int attrLen = in.readInt();
                    if (attrLen < 0) {
                        return null;
                    }
                    if ("Code".equals(attrName) && attrLen >= 10) {
                        in.readUnsignedShort(); // max_stack
                        in.readUnsignedShort(); // max_locals
                        int codeLen = in.readInt();
                        if (codeLen < 0 || codeLen > attrLen - 8) {
                            return null;
                        }
                        skipFully(in, codeLen);
                        int exCount = in.readUnsignedShort();
                        skipFully(in, exCount * 8);
                        int subCount = in.readUnsignedShort();
                        for (int s = 0; s < subCount; s++) {
                            String subName = cp.utf8At(in.readUnsignedShort());
                            int subLen = in.readInt();
                            if (subLen < 0) {
                                return null;
                            }
                            if ("LineNumberTable".equals(subName) && subLen >= 2) {
                                int lineEntries = in.readUnsignedShort();
                                for (int le = 0; le < lineEntries; le++) {
                                    in.readUnsignedShort(); // start_pc
                                    int lineNo = in.readUnsignedShort();
                                    if (lineNo > 0) {
                                        minLine = Math.min(minLine, lineNo);
                                        maxLine = Math.max(maxLine, lineNo);
                                    }
                                }
                            } else {
                                skipFully(in, subLen);
                            }
                        }
                    } else if (collectTyped && "Signature".equals(attrName) && attrLen == 2) {
                        String sig = cp.utf8At(in.readUnsignedShort());
                        if (sig != null) {
                            ClassFileDescriptorParser.addTypedFromDescriptor(sig, "signature", typed);
                        }
                    } else if (collectTyped && "Exceptions".equals(attrName) && attrLen >= 2) {
                        int exCount = in.readUnsignedShort();
                        for (int e = 0; e < exCount; e++) {
                            String ex = ClassFileDescriptorParser.internalToFqcn(cp.classInternalAt(in.readUnsignedShort()));
                            if (ex != null) {
                                typed.computeIfAbsent(ex, k -> new LinkedHashSet<>()).add("signature");
                            }
                        }
                    } else {
                        skipFully(in, attrLen);
                    }
                }
                boolean synthetic = (mAccess & 0x1000) != 0 || (mAccess & 0x0040) != 0;
                if (!synthetic && mName != null && !"<clinit>".equals(mName) && mDesc != null) {
                    int start = minLine == Integer.MAX_VALUE ? 0 : minLine;
                    outlines.add(new MethodOutline(mName, mDesc, formatMethodSignature(mName, mDesc, selfFqcn),
                            mAccess, start, start == 0 ? 0 : maxLine));
                }
            }
            return new ParsedMembers(outlines, typed);
        } catch (IOException | RuntimeException e) {
            return null;
        }
    }

    /**
     * Finds a class's event listener methods without loading it: methods with a runtime-visible
     * {@code @com.atlassian.event.api.EventListener} or Spring {@code @EventListener} and exactly one object
     * parameter, and whether it implements {@code com.atlassian.event.EventListener} itself. Null when the bytes are
     * not a class file.
     */
    public static ListenerScan readEventListeners(byte[] classBytes) {
        if (classBytes == null || classBytes.length < 24) {
            return null;
        }
        try (DataInputStream in = new DataInputStream(new ByteArrayInputStream(classBytes))) {
            ConstantPool cp = readConstantPool(in);
            if (cp == null) {
                return null;
            }
            in.readUnsignedShort(); // access_flags
            in.readUnsignedShort(); // this_class
            in.readUnsignedShort(); // super_class
            boolean legacy = false;
            int ifaceCount = in.readUnsignedShort();
            for (int i = 0; i < ifaceCount; i++) {
                legacy |= LEGACY_EVENT_LISTENER.equals(
                        ClassFileDescriptorParser.internalToFqcn(cp.classInternalAt(in.readUnsignedShort())));
            }
            int fieldCount = in.readUnsignedShort();
            for (int i = 0; i < fieldCount; i++) {
                skipFully(in, 6);
                skipAttributes(in);
            }
            List<ListenerMethod> methods = new ArrayList<>();
            Set<String> literals = new TreeSet<>();
            int methodCount = in.readUnsignedShort();
            for (int i = 0; i < methodCount; i++) {
                in.readUnsignedShort(); // access_flags
                String name = cp.utf8At(in.readUnsignedShort());
                String desc = cp.utf8At(in.readUnsignedShort());
                String via = null;
                int attrCount = in.readUnsignedShort();
                for (int a = 0; a < attrCount; a++) {
                    String attrName = cp.utf8At(in.readUnsignedShort());
                    int len = in.readInt();
                    if (len < 0) {
                        return null;
                    }
                    if ("RuntimeVisibleAnnotations".equals(attrName)) {
                        String found = listenerAnnotation(cp, in.readNBytes(len));
                        via = via != null ? via : found;
                    } else if (legacy && "Code".equals(attrName)) {
                        classLiterals(cp, in.readNBytes(len), literals);
                    } else {
                        skipFully(in, len);
                    }
                }
                String event = via == null ? null : singleObjectParameter(desc);
                if (event != null) {
                    methods.add(new ListenerMethod(name, desc, event, via));
                }
            }
            return new ListenerScan(List.copyOf(methods), legacy, Set.copyOf(literals));
        } catch (IOException | RuntimeException e) {
            return null;
        }
    }

    /**
     * The classes a method's Code attribute loads with {@code ldc} / {@code ldc_w} (class literals), walking the
     * instructions so that no operand byte is read as an opcode. Stops quietly at anything it does not know.
     */
    private static void classLiterals(ConstantPool cp, byte[] codeAttr, Set<String> out) {
        if (codeAttr.length < 8) {
            return;
        }
        int codeLength = ((codeAttr[4] & 0xff) << 24) | ((codeAttr[5] & 0xff) << 16) | ((codeAttr[6] & 0xff) << 8)
                | (codeAttr[7] & 0xff);
        if (codeLength <= 0 || codeLength > codeAttr.length - 8) {
            return;
        }
        int base = 8;
        int pc = 0;
        while (pc < codeLength) {
            int op = codeAttr[base + pc] & 0xff;
            if (op == 0x12 || op == 0x13) {   // ldc, ldc_w
                if (pc + (op == 0x12 ? 1 : 2) >= codeLength) {
                    return;
                }
                int idx = op == 0x12 ? codeAttr[base + pc + 1] & 0xff
                        : ((codeAttr[base + pc + 1] & 0xff) << 8) | (codeAttr[base + pc + 2] & 0xff);
                String internal = cp.classInternalAt(idx);
                if (internal != null && !internal.startsWith("[")) {
                    out.add(ClassFileDescriptorParser.internalToFqcn(internal));
                }
            }
            int length = instructionLength(codeAttr, base, pc, codeLength);
            if (length <= 0) {
                return;
            }
            pc += length;
        }
    }

    /** The length of the instruction at {@code pc}, or 0 when it is not a known opcode or runs past the code. */
    static int instructionLength(byte[] b, int base, int pc, int codeLength) {
        int op = b[base + pc] & 0xff;
        if (op == 0xaa || op == 0xab) {   // tableswitch, lookupswitch: padded to a multiple of 4 from the code's start
            int at = pc + 1 + ((4 - ((pc + 1) % 4)) % 4);
            if (at + 12 > codeLength) {
                return 0;
            }
            long length;
            if (op == 0xaa) {
                long low = readInt(b, base + at + 4);
                long high = readInt(b, base + at + 8);
                if (high < low) {
                    return 0;
                }
                length = at + 12L + (high - low + 1) * 4 - pc;
            } else {
                long pairs = readInt(b, base + at + 4);
                if (pairs < 0) {
                    return 0;
                }
                length = at + 8L + pairs * 8 - pc;
            }
            return length > 0 && pc + length <= codeLength ? (int) length : 0;
        }
        if (op == 0xc4) {   // wide: iinc takes 6 bytes, the loads and stores 4
            return pc + 1 < codeLength && (b[base + pc + 1] & 0xff) == 0x84 ? 6 : 4;
        }
        int length = op < OPCODE_LENGTHS.length ? OPCODE_LENGTHS[op] : 0;
        return length > 0 && pc + length <= codeLength ? length : 0;
    }

    private static int readInt(byte[] b, int at) {
        return ((b[at] & 0xff) << 24) | ((b[at + 1] & 0xff) << 16) | ((b[at + 2] & 0xff) << 8) | (b[at + 3] & 0xff);
    }

    /** Instruction lengths by opcode (0x00 to 0xc9, JVMS 6.5); 0 for the switches and wide, which vary. */
    private static final int[] OPCODE_LENGTHS = opcodeLengths();

    private static int[] opcodeLengths() {
        int[] l = new int[0xca];
        Arrays.fill(l, 1);
        l[0x10] = 2;                                    // bipush
        l[0x11] = 3;                                    // sipush
        l[0x12] = 2;                                    // ldc
        l[0x13] = 3;                                    // ldc_w
        l[0x14] = 3;                                    // ldc2_w
        Arrays.fill(l, 0x15, 0x1a, 2);        // iload .. aload
        Arrays.fill(l, 0x36, 0x3b, 2);        // istore .. astore
        l[0x84] = 3;                                    // iinc
        Arrays.fill(l, 0x99, 0xa9, 3);        // if<cond>, if_<cmp>, goto, jsr
        l[0xa9] = 2;                                    // ret
        l[0xaa] = 0;                                    // tableswitch
        l[0xab] = 0;                                    // lookupswitch
        Arrays.fill(l, 0xb2, 0xb9, 3);        // get/put static/field, invokevirtual/special/static
        l[0xb9] = 5;                                    // invokeinterface
        l[0xba] = 5;                                    // invokedynamic
        l[0xbb] = 3;                                    // new
        l[0xbc] = 2;                                    // newarray
        l[0xbd] = 3;                                    // anewarray
        l[0xc0] = 3;                                    // checkcast
        l[0xc1] = 3;                                    // instanceof
        l[0xc4] = 0;                                    // wide
        l[0xc5] = 4;                                    // multianewarray
        l[0xc6] = 3;                                    // ifnull
        l[0xc7] = 3;                                    // ifnonnull
        l[0xc8] = 5;                                    // goto_w
        l[0xc9] = 5;                                    // jsr_w
        return l;
    }

    /** Which listener annotation a method's RuntimeVisibleAnnotations carry, or null. */
    private static String listenerAnnotation(ConstantPool cp, byte[] attr) {
        try (DataInputStream in = new DataInputStream(new ByteArrayInputStream(attr))) {
            int count = in.readUnsignedShort();
            for (int i = 0; i < count; i++) {
                String type = cp.utf8At(in.readUnsignedShort());
                String fqcn = type != null && type.startsWith("L") && type.endsWith(";")
                        ? ClassFileDescriptorParser.internalToFqcn(type.substring(1, type.length() - 1)) : null;
                if (ATLASSIAN_EVENT_LISTENER.equals(fqcn)) {
                    return "atlassian-event";
                }
                if (SPRING_EVENT_LISTENER.equals(fqcn)) {
                    return "spring";
                }
                skipAnnotationPairs(in, 0);
            }
        } catch (IOException | RuntimeException e) {
            // a malformed annotation: not a listener we can name
        }
        return null;
    }

    private static void skipAnnotationPairs(DataInputStream in, int depth) throws IOException {
        int pairs = in.readUnsignedShort();
        for (int p = 0; p < pairs; p++) {
            in.readUnsignedShort(); // element_name_index
            skipElementValue(in, depth);
        }
    }

    private static void skipElementValue(DataInputStream in, int depth) throws IOException {
        if (depth > 32) {
            throw new IOException("annotation nested too deep");
        }
        int tag = in.readUnsignedByte();
        switch (tag) {
            case 'B', 'C', 'D', 'F', 'I', 'J', 'S', 'Z', 's', 'c' -> skipFully(in, 2);
            case 'e' -> skipFully(in, 4);
            case '@' -> {
                in.readUnsignedShort(); // type_index
                skipAnnotationPairs(in, depth + 1);
            }
            case '[' -> {
                int n = in.readUnsignedShort();
                for (int i = 0; i < n; i++) {
                    skipElementValue(in, depth + 1);
                }
            }
            default -> throw new IOException("unknown element_value tag " + tag);
        }
    }

    private static void skipAttributes(DataInputStream in) throws IOException {
        int count = in.readUnsignedShort();
        for (int a = 0; a < count; a++) {
            in.readUnsignedShort();
            int len = in.readInt();
            if (len < 0) {
                throw new IOException("negative attribute length");
            }
            skipFully(in, len);
        }
    }

    /** The class name of a method descriptor's only parameter, when it has exactly one and it is an object type. */
    static String singleObjectParameter(String descriptor) {
        if (descriptor == null || !descriptor.startsWith("(L")) {
            return null;
        }
        int semi = descriptor.indexOf(';');
        if (semi < 0 || semi + 1 >= descriptor.length() || descriptor.charAt(semi + 1) != ')') {
            return null;
        }
        return ClassFileDescriptorParser.internalToFqcn(descriptor.substring(2, semi));
    }

    /**
     * Parses a class file's constant pool and extracts class names referenced by {@code CONSTANT_Class},
     * {@code CONSTANT_NameAndType} descriptors, {@code CONSTANT_MethodType} descriptors, and {@code Signature}
     * / annotation {@code CONSTANT_Utf8} slots — while ignoring plain {@code CONSTANT_String} text literals.
     */
    public static Set<String> constantPoolClasses(byte[] classBytes) {
        Set<String> out = new TreeSet<>();
        if (classBytes == null || classBytes.length < 10) {
            return out;
        }
        try (DataInputStream in = new DataInputStream(new ByteArrayInputStream(classBytes))) {
            ConstantPool cp = readConstantPool(in);
            if (cp == null) {
                return out;
            }
            for (int idx : cp.classNameIndices()) {
                String internal = cp.utf8At(idx);
                if (internal != null) {
                    ClassFileDescriptorParser.addInternalClassName(internal, out);
                }
            }
            for (int idx : cp.descriptorOrSigIndices()) {
                String desc = cp.utf8At(idx);
                if (desc != null) {
                    extractSignatureOrDescriptorClasses(desc, out);
                }
            }
            // Scan remaining non-String Utf8 entries that look like field/class descriptors or generic Signatures
            // (covers Signature attributes, LocalVariableTypeTable, RuntimeVisibleAnnotations, Record components).
            for (int i = 1; i < cp.count(); i++) {
                if (cp.isStringLiteral()[i]) {
                    continue;
                }
                String s = cp.utf8()[i];
                if (s != null && s.indexOf('L') >= 0 && s.indexOf(';') >= 0 && s.indexOf('/') >= 0
                        && ClassFileDescriptorParser.looksLikeJvmTypeOrSignature(s)) {
                    extractSignatureOrDescriptorClasses(s, out);
                }
            }
        } catch (IOException | RuntimeException e) {
            // malformed or partial class file
        }
        return out;
    }

    static String formatMethodSignature(String name, String descriptor, String ownerFqcn) {
        return ClassFileDescriptorParser.formatMethodSignature(name, descriptor, ownerFqcn);
    }

    static void extractSignatureOrDescriptorClasses(String descriptor, Set<String> out) {
        ClassFileDescriptorParser.extractSignatureOrDescriptorClasses(descriptor, out);
    }

    private static void skipFully(DataInputStream in, int n) throws IOException {
        int remaining = n;
        while (remaining > 0) {
            int skipped = in.skipBytes(remaining);
            if (skipped <= 0) {
                throw new IOException("Unexpected EOF");
            }
            remaining -= skipped;
        }
    }
}
