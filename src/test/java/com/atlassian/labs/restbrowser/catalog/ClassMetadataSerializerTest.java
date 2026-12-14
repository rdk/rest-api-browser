package com.atlassian.labs.restbrowser.catalog;

import jakarta.ws.rs.QueryParam;
import jakarta.ws.rs.core.Context;
import jakarta.ws.rs.core.UriInfo;
import org.junit.Test;

import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.reflect.Method;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

public class ClassMetadataSerializerTest {

    /** Like Swagger's: documents a parameter, binds nothing. */
    @Retention(RetentionPolicy.RUNTIME)
    @interface ApiParam {
    }

    public static final class Body {
    }

    public static final class Resource {
        public void create(@QueryParam("x") String x, @Context UriInfo info, @ApiParam Body body) {
        }
    }

    @Test
    public void aDocumentedBodyParameterIsStillTheBody() throws Exception {
        Method m = Resource.class.getMethod("create", String.class, UriInfo.class, Body.class);
        assertEquals(Body.class, ClassMetadataSerializer.findEntityParameterType(m, null));
    }

    @Test
    public void bindingsAreMatchedByPackage() {
        assertTrue(ClassMetadataSerializer.isBinding("javax.ws.rs.PathParam"));
        assertTrue(ClassMetadataSerializer.isBinding("jakarta.ws.rs.core.Context"));
        assertTrue(ClassMetadataSerializer.isBinding("jakarta.ws.rs.container.Suspended"));
        assertTrue(ClassMetadataSerializer.isBinding("org.glassfish.jersey.media.multipart.FormDataParam"));
        assertTrue(ClassMetadataSerializer.isBinding("com.atlassian.plugins.rest.api.multipart.MultipartFormParam"));
        assertFalse(ClassMetadataSerializer.isBinding("io.swagger.annotations.ApiParam"));
        assertFalse(ClassMetadataSerializer.isBinding("jakarta.ws.rs.DefaultValue"));
        assertFalse(ClassMetadataSerializer.isBinding("jakarta.validation.Valid"));
    }
}
