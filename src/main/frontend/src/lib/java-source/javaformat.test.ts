import { describe, expect, it } from 'vitest';
import { formatJavaSource } from '.';

describe('javaformat', () => {
  it('reformats compressed CFR annotations, spacing, indentation, and blank lines', () => {
    const raw = [
      'package com.example.rest;',
      'import jakarta.ws.rs.GET;',
      'import jakarta.ws.rs.core.Response;',
      'public class DemoResource {',
      '   @GET',
      '   @ApiResponses({@ApiResponse(content=@Content(array=@ArraySchema(schema=@Schema(implementation=RestUsageInfoResponse.class)), mediaType="application/json"), description="A JSON response", responseCode="200"), @ApiResponse(description="Missing", responseCode="400")})',
      '   public final Response getUsage(@QueryParam("pluginKey") String key) {',
      '      if(key==null){return Response.status(400).build();}',
      '      return Response.ok().build();',
      '   }',
      '   private void helper(){doA();doB();}',
      '}',
    ].join('\n');

    const pretty = formatJavaSource(raw);
    expect(pretty).toContain('package com.example.rest;\n\nimport jakarta.ws.rs.GET;');
    expect(pretty).toContain('import jakarta.ws.rs.core.Response;\n\npublic class DemoResource {');
    // Long single-line @ApiResponses annotation expanded across multiple indented lines
    expect(pretty).toContain('    @ApiResponses({\n        @ApiResponse(');
    expect(pretty).toContain('implementation = RestUsageInfoResponse.class');
    // Compressed control block and method block expanded with 4-space indentation
    expect(pretty).toContain('        if (key==null) {\n            return Response.status(400).build();\n        }');
    expect(pretty).toContain('    private void helper() {\n        doA();\n        doB();\n    }');
  });

  it('wraps long method signatures and preserves comments, strings, and empty blocks', () => {
    const raw = [
      'public class LongSig {',
      '    // keep if(x){y();} inside comment',
      '    public Response fetch(@QueryParam("pluginKey") String pluginKey, @QueryParam("expand") String expand, @QueryParam("maxResults") int maxResults) {',
      '        String s = "if(a){b();}";',
      '        return Response.ok(s).build();',
      '    }',
      '    public void noop() {}',
      '}',
    ].join('\n');
    const pretty = formatJavaSource(raw);
    expect(pretty).toContain('    // keep if(x){y();} inside comment');
    expect(pretty).toContain('String s = "if(a){b();}";');
    expect(pretty).toContain('    public Response fetch(\n        @QueryParam("pluginKey") String pluginKey,\n        @QueryParam("expand") String expand,\n        @QueryParam("maxResults") int maxResults\n    ) {');
    expect(pretty).toContain('    public void noop() {}');
    // its own output, formatted again, stays as it is: the wrapped header is read back as one line
    expect(formatJavaSource(pretty)).toBe(pretty);
  });

  it('tracks braces on /* synthetic */ declarations and mid-line block comments', () => {
    const raw = [
      'public class Syn {',
      '    /* synthetic */ public void bridge() {',
      '        int x = /* comment { ignored */ 1;',
      '    }',
      '    public void after() {}',
      '}',
    ].join('\n');
    const pretty = formatJavaSource(raw);
    expect(pretty).toContain('    /* synthetic */ public void bridge() {\n        int x = /* comment { ignored */ 1;\n    }');
    expect(pretty).toContain('\n    public void after() {}');
  });

  it('preserves Java 15+ text blocks verbatim and tracks mid-line or back-to-back block comments', () => {
    const raw = [
      'public class TextBlocks {',
      '    public String sql() {',
      '        String q = """',
      '              SELECT id /* keep */',
      '                FROM users WHERE brace = "{}"',
      '',
      '              """;',
      '        int a = 1; /* multi-line',
      '        comment { ignored */ /* another',
      '        comment } */ int b = 2;',
      '        if(a<b){return q;}',
      '        return "";',
      '    }',
      '    public void trailingMethod() {}',
      '}',
    ].join('\n');
    const pretty = formatJavaSource(raw);
    expect(pretty).toContain('              SELECT id /* keep */\n                FROM users WHERE brace = "{}"\n\n              """;');
    expect(pretty).toContain('if (a<b) {');
    expect(pretty).toContain('\n    public void trailingMethod() {}');
  });

  it('keeps a text block in a multi-line annotation as written, and formatting twice changes nothing', () => {
    const block = ['        {', '          "a": 1', '        }', '        """)'];
    const raw = [
      'class A {',
      '    @Schema(description = "d", example = """',
      ...block,
      '    String x;',
      '    @ApiResponses({@ApiResponse(content=@Content(schema=@Schema(implementation=RestUsageInfoResponse.class)), description="A JSON response", responseCode="200")})',
      '    public void m(){if(a){b();}}',
      '}',
    ].join('\n');
    const once = formatJavaSource(raw);
    // the block's lines and its closing delimiter keep their spaces: they decide the string's text
    expect(once).toContain('example = """\n' + block.join('\n') + '\n    String x;');
    expect(formatJavaSource(once)).toBe(once);
  });
});
