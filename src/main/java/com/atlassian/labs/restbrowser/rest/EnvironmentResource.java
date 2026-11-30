package com.atlassian.labs.restbrowser.rest;

import com.atlassian.annotations.security.SystemAdminOnly;
import com.atlassian.labs.restbrowser.inspect.EnvironmentInspector;
import com.atlassian.plugin.PluginAccessor;
import com.atlassian.sal.api.ApplicationProperties;
import com.atlassian.sal.api.user.UserManager;
import jakarta.inject.Inject;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.ws.rs.GET;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.Produces;
import jakarta.ws.rs.core.Context;
import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.Response;

/**
 * Exposes read-only instance, cluster topology, JVM, heap, safe paths, and OSGi/plugin runtime counts for system
 * administrators (powers the titlebar instance/node/cluster tooltip dialog).
 */
@Path("/environment")
@SystemAdminOnly
public class EnvironmentResource {

    private final UserManager userManager;
    private final ApplicationProperties applicationProperties;
    private final PluginAccessor pluginAccessor;
    private final EnvironmentInspector inspector;

    @Inject
    public EnvironmentResource(UserManager userManager, ApplicationProperties applicationProperties,
                               PluginAccessor pluginAccessor, EnvironmentInspector inspector) {
        this.userManager = userManager;
        this.applicationProperties = applicationProperties;
        this.pluginAccessor = pluginAccessor;
        this.inspector = inspector;
    }

    @GET
    @Produces(MediaType.APPLICATION_JSON)
    public Response get(@Context HttpServletRequest request) {
        Response denied = RestAuth.requireSysadmin(userManager, request);
        if (denied != null) {
            return denied;
        }
        String json = inspector.collectJson(applicationProperties, pluginAccessor);
        return Response.ok(json, RestAuth.JSON_MEDIA_TYPE)
                .header("Cache-Control", "private, no-store")
                .build();
    }
}
