import { describe, expect, it } from 'vitest';
import {
  annotationTokens, extractAnnotationClassMap, extractClassOutline, linkAnnotationTokens, normalizeRestPath,
} from '../lib/java-source';
import { fallbackJavaType, matchOutlineEndpoints } from './restoutline';
import { shortJava } from './details';
import type { Module, Operation } from './types';

describe('javarefs with the catalog', () => {
  it('maps parameter shorthands to Java types', () => {
    expect(fallbackJavaType('string')).toBe('java.lang.String');
    expect(fallbackJavaType('File')).toBe('com.atlassian.plugins.rest.api.multipart.FilePart');
  });

  it('matches decompiled REST endpoint methods to catalog operations preferring the current module', () => {
    const lines = [
      '@Path("/issue")',
      'public class IssueResource {',
      '    @GET',
      '    @Path("/{issueIdOrKey: [^/]+}")',
      '    public Response getIssue(@PathParam("issueIdOrKey") String key) { return null; }',
      '    @POST',
      '    public Response createIssue(String body) { return null; }',
      '}',
    ];
    const outline = extractClassOutline(lines);
    expect(normalizeRestPath('/issue/{issueIdOrKey: [^/]+}/')).toBe('issue/{}');
    const modV2 = { id: 'jira:v2', path: 'api/2', plugin: { key: 'jira', name: 'Jira' } } as unknown as Module;
    const modLatest = { id: 'jira:latest', path: 'api/latest', plugin: { key: 'jira', name: 'Jira' } } as unknown as Module;
    const modules = new Map<string, Module>([['jira:v2', modV2], ['jira:latest', modLatest]]);
    const ops: Operation[] = [
      { key: 'jira:latest:GET:issue/{}', module: 'jira:latest', method: 'GET', path: 'issue/{id}', consumes: [], produces: [], params: [] },
      { key: 'jira:v2:GET:issue/{}', module: 'jira:v2', method: 'GET', path: 'issue/{issueIdOrKey}', consumes: [], produces: [], params: [] },
      { key: 'jira:v2:POST:issue', module: 'jira:v2', method: 'POST', path: 'issue', consumes: [], produces: [], params: [] },
    ];
    const matched = matchOutlineEndpoints(outline, ops, modules, 'jira:v2:GET:issue/{}');
    expect(matched.get(4)).toMatchObject({ op: ops[1], fullPath: '/rest/api/2/issue/{issueIdOrKey}' });
    expect(matched.get(6)).toMatchObject({ op: ops[2], fullPath: '/rest/api/2/issue' });
  });

  it('links nested OpenAPI annotations and implementation class literals in Method view', () => {
    const raw = '@io.swagger.v3.oas.annotations.responses.ApiResponses({'
      + '@io.swagger.v3.oas.annotations.responses.ApiResponse('
      + 'content=@io.swagger.v3.oas.annotations.media.Content('
      + 'array=@io.swagger.v3.oas.annotations.media.ArraySchema('
      + 'schema=@io.swagger.v3.oas.annotations.media.Schema(implementation=com.example.usage.RestUsageInfoResponse.class)), '
      + 'mediaType="application/json"), description="A JSON response for com.fake.InString.class", responseCode="200")})';
    const classMap = extractAnnotationClassMap(raw);
    expect(classMap.get('RestUsageInfoResponse')).toBe('com.example.usage.RestUsageInfoResponse');
    expect(classMap.get('Schema')).toBe('io.swagger.v3.oas.annotations.media.Schema');
    expect(classMap.get('ArraySchema')).toBe('io.swagger.v3.oas.annotations.media.ArraySchema');
    expect(classMap.get('InString')).toBeUndefined();

    // Short display mode
    const shortSpans = linkAnnotationTokens(annotationTokens(shortJava(raw), 80), classMap);
    expect(shortSpans.find((s) => s.text === 'RestUsageInfoResponse')?.target).toBe('com.example.usage.RestUsageInfoResponse');
    expect(shortSpans.find((s) => s.text === '@Schema')?.target).toBe('io.swagger.v3.oas.annotations.media.Schema');
    expect(shortSpans.find((s) => s.text === '@ApiResponse')?.target).toBe('io.swagger.v3.oas.annotations.responses.ApiResponse');

    // Full names display mode
    const fullSpans = linkAnnotationTokens(annotationTokens(raw, 80), classMap);
    expect(fullSpans.find((s) => s.text === 'RestUsageInfoResponse')?.target).toBe('com.example.usage.RestUsageInfoResponse');
    expect(fullSpans.find((s) => s.text === '@io.swagger.v3.oas.annotations.media.Schema')?.target)
      .toBe('io.swagger.v3.oas.annotations.media.Schema');
  });
});
