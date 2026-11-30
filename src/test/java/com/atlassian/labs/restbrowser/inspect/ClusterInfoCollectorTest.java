package com.atlassian.labs.restbrowser.inspect;

import org.junit.Test;

import java.net.InetSocketAddress;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicInteger;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

public class ClusterInfoCollectorTest {

    @Test
    public void readsConfluenceClusterTopologyAndSortsLocalNodeFirst() {
        record FakeClusterInfo(String name, int memberCount) {
            public String getName() { return name; }
            public int getMemberCount() { return memberCount; }
        }
        record FakeConfNode(String id, String name, InetSocketAddress addr, boolean local) {
            public String getAnonymizedNodeIdentifier() { return id; }
            public Optional<String> humanReadableNodeName() { return Optional.ofNullable(name); }
            public InetSocketAddress getLocalSocketAddress() { return addr; }
            public boolean isLocal() { return local; }
        }
        FakeConfNode remote = new FakeConfNode("8b3e9d02", "node-2",
                InetSocketAddress.createUnresolved("10.0.0.12", 5801), false);
        FakeConfNode local = new FakeConfNode("4a7f2c01", "node-1",
                InetSocketAddress.createUnresolved("10.0.0.11", 5801), true);

        Object cm = new Object() {
            @SuppressWarnings("unused") public boolean isClustered() { return true; }
            @SuppressWarnings("unused") public Object getClusterInformation() { return new FakeClusterInfo("dc-cluster", 2); }
            @SuppressWarnings("unused") public long getClusterUptime() { return 756_000_000L; }
            @SuppressWarnings("unused") public Object getThisNodeInformation() { return local; }
            @SuppressWarnings("unused") public List<FakeConfNode> getAllNodesInformation() { return List.of(remote, local); }
        };

        ClusterInfoCollector.ClusterInfo info = ClusterInfoCollector.readConfluenceClusterManager(cm);
        assertTrue(info.clustered());
        assertEquals("dc-cluster", info.name());
        assertEquals("4a7f2c01", info.nodeId());
        assertEquals("node-1", info.nodeName());
        assertEquals(756_000_000L, info.uptimeMs());
        assertEquals(2, info.nodeCount());
        assertEquals(2, info.nodes().size());
        assertTrue(info.nodes().get(0).local());
        assertEquals("4a7f2c01", info.nodes().get(0).id());
        assertEquals("node-1", info.nodes().get(0).name());
        assertEquals("10.0.0.11:5801", info.nodes().get(0).address());
        assertEquals("ACTIVE", info.nodes().get(0).state());
        assertFalse(info.nodes().get(1).local());
        assertEquals("8b3e9d02", info.nodes().get(1).id());
    }

    @Test
    public void readsJiraClusterTopologyWithStatesAndActiveSorting() {
        enum State { ACTIVE, OFFLINE }
        record FakeJiraNode(String id, State state, String ip) {
            public String getNodeId() { return id; }
            public State getState() { return state; }
            public String getIp() { return ip; }
        }
        List<FakeJiraNode> allNodes = List.of(
                new FakeJiraNode("jira-node-3", State.OFFLINE, "10.0.0.13"),
                new FakeJiraNode("jira-node-1", State.ACTIVE, "10.0.0.11"),
                new FakeJiraNode("jira-node-2", State.ACTIVE, "10.0.0.12"));

        Object cm = new Object() {
            @SuppressWarnings("unused") public boolean isClustered() { return true; }
            @SuppressWarnings("unused") public String getNodeId() { return "jira-node-2"; }
            @SuppressWarnings("unused") public List<FakeJiraNode> getAllNodes() { return allNodes; }
        };

        ClusterInfoCollector.ClusterInfo info = ClusterInfoCollector.readJiraClusterManager(cm);
        assertTrue(info.clustered());
        assertEquals("jira-node-2", info.nodeId());
        assertEquals(3, info.nodeCount());
        assertEquals("jira-node-2", info.nodes().get(0).id());
        assertTrue(info.nodes().get(0).local());
        assertEquals("ACTIVE", info.nodes().get(0).state());
        assertEquals("jira-node-1", info.nodes().get(1).id());
        assertEquals("ACTIVE", info.nodes().get(1).state());
        assertEquals("jira-node-3", info.nodes().get(2).id());
        assertEquals("OFFLINE", info.nodes().get(2).state());
    }

    @Test
    public void degradesSafelyCachesAndCapsNodeCount() {
        assertEquals(ClusterInfoCollector.STANDALONE, ClusterInfoCollector.readConfluenceClusterManager(null));
        assertEquals(ClusterInfoCollector.STANDALONE, ClusterInfoCollector.readJiraClusterManager(null));

        ClusterInfoCollector throwing = new ClusterInfoCollector(() -> {
            throw new IllegalStateException("boom");
        }, 1_000L);
        assertEquals(ClusterInfoCollector.STANDALONE, throwing.collect());

        AtomicInteger calls = new AtomicInteger();
        ClusterInfoCollector cached = new ClusterInfoCollector(() -> {
            int c = calls.incrementAndGet();
            return new ClusterInfoCollector.ClusterInfo(true, "c" + c, "n1", "node-1", 1000L, 1,
                    List.of(new ClusterInfoCollector.ClusterNode("n1", "node-1", "10.0.0.1:5801", "ACTIVE", true)));
        }, 60_000L);
        assertEquals("c1", cached.collect().name());
        assertEquals("c1", cached.collect().name());
        assertEquals(1, calls.get());
    }
}
