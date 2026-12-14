package com.atlassian.labs.restbrowser.servlet;

import com.atlassian.sal.api.ApplicationProperties;
import com.atlassian.sal.api.UrlMode;
import org.junit.Test;

import static org.junit.Assert.assertEquals;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

public class BaseUrlsTest {

    @Test
    public void trimsAndDropsTrailingSlashesAndFallsBackToTheRelativeUrl() {
        ApplicationProperties props = mock(ApplicationProperties.class);
        when(props.getBaseUrl(UrlMode.RELATIVE)).thenReturn("/jira//");
        when(props.getBaseUrl(UrlMode.CANONICAL)).thenReturn(" https://jira.example/jira/ ");
        assertEquals("/jira", BaseUrls.relative(props));
        assertEquals("https://jira.example/jira", BaseUrls.canonicalOrRelative(props));
        when(props.getBaseUrl(UrlMode.CANONICAL)).thenReturn("  ");
        assertEquals("/jira", BaseUrls.canonicalOrRelative(props));
        assertEquals("", BaseUrls.relative(null));
        assertEquals("", BaseUrls.stripTrailingSlashes("/"));
    }
}
