package com.atlassian.labs.restbrowser.rest;

import com.atlassian.labs.restbrowser.json.JsonParser;
import org.junit.Test;

import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

public class McpProtocolCatalogTest {

    private static final Pattern TOOL_NAME = Pattern.compile("\\b[a-z]+(?:_[a-z]+)+\\b");
    private static final Set<String> CATALOG_TOOLS = Set.of("search_operations", "resolve_url", "get_catalog_summary", "export_module_openapi");

    private static String instructions(boolean sysadmin) {
        return (String) JsonParser.parseObject(McpProtocolCatalog.buildInitializeResult(sysadmin, "1.0")).get("instructions");
    }

    private static Set<String> named(String text) {
        Set<String> out = new TreeSet<>();
        Matcher m = TOOL_NAME.matcher(text);
        while (m.find()) {
            out.add(m.group());
        }
        return out;
    }

    @SuppressWarnings("unchecked")
    private static Set<String> tools(boolean sysadmin) {
        List<Object> list = (List<Object>) JsonParser.parseObject(McpProtocolCatalog.buildToolsList(sysadmin)).get("tools");
        return list.stream().map(t -> (String) ((Map<String, Object>) t).get("name")).collect(Collectors.toSet());
    }

    @Test
    public void sysadminInstructionsRouteEachQuestionFamilyToItsTool() {
        String text = instructions(true);
        assertTrue("short enough for every client: " + text.length(), text.length() <= 1500);
        Set<String> named = named(text);
        assertTrue(named.containsAll(Set.of("resolve_url", "search_operations", "investigate_operation_context",
                "decompile_source", "grep_bytecode", "find_callers", "find_implementations", "inspect_class",
                "inspect_plugin", "read_bundle_resource", "get_environment", "find_event_listeners", "inspect_package")));
        assertTrue("every tool named exists: " + named, tools(true).containsAll(named));
        assertTrue(text.contains("scope=method"));
        assertTrue(text.contains("maxLines"));
        assertTrue(text.contains("loadedFrom"));
        assertTrue(text.contains("rab://llms-full.txt"));
    }

    @Test
    public void licensedInstructionsNameOnlyTheCatalogTools() {
        String text = instructions(false);
        assertTrue(text.length() <= 1500);
        Set<String> named = named(text);
        assertFalse(named.isEmpty());
        assertTrue("only catalog tools: " + named, CATALOG_TOOLS.containsAll(named));
        assertEquals(CATALOG_TOOLS, tools(false));
        assertTrue(text.contains("system administrator"));
        assertTrue(text.contains("rab://llms-full.txt"));
    }

    @Test
    @SuppressWarnings("unchecked")
    public void toolDescriptionsSayWhenToUseThem() {
        List<Object> list = (List<Object>) JsonParser.parseObject(McpProtocolCatalog.buildToolsList(true)).get("tools");
        for (Object t : list) {
            Map<String, Object> tool = (Map<String, Object>) t;
            String description = (String) tool.get("description");
            assertTrue(tool.get("name") + ": " + description, description.startsWith("Use when") || description.startsWith("Use first"));
        }
    }
}
