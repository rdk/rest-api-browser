// The classic page's configuration, from the data attribute of #rab-config (browser.vm) into window.RAB, before
// AngularJS starts. It is a file, not an inline script, because a Content Security Policy without 'unsafe-inline'
// (Confluence 11 sends one) blocks inline scripts and event handlers. The products load the page's resources in the
// head, before #rab-config exists: then it waits for the document to be ready, queued before AngularJS, which
// bootstraps from the same queue (jQuery's when the product has jQuery, else DOMContentLoaded), loaded after this file.
window.RAB = window.RAB || {};
(function () {
    'use strict';

    function readConfig(el) {
        var b64 = el.getAttribute('data-config-b64') || '';
        if (!b64) return {};
        var bin = atob(b64);
        var bytes = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return JSON.parse(new TextDecoder('utf-8').decode(bytes));
    }

    // Bamboo's global hashchange listener interferes with AngularJS routing on initial hash loads. Queued from a ready
    // callback, the replaceState runs after AngularJS has started, as it did from the end of the page's body.
    function workAroundBamboo() {
        window.RAB.originalHash = location.hash;
        var $ = window.jQuery;
        if (!$ || !$._data) return;
        var events = $._data($(window)[0], 'events');
        if (events && events.hashchange) {
            events.hashchange = events.hashchange.filter(function (d) {
                return !/m\.Adapter\.trigger/.test(d.handler.toString());
            });
        }
        $(function () {
            window.history.replaceState({}, 'REST API Browser',
                (window.RAB.baseUrl || '') + '/plugins/servlet/restbrowser' + (window.RAB.originalHash || ''));
        });
    }

    function apply() {
        var el = document.getElementById('rab-config');
        if (!el) return false;
        var cfg = readConfig(el);
        window.RAB.product = cfg.product || '';
        window.RAB.baseUrl = cfg.baseUrl || '';
        window.RAB.rest = { services: cfg.services || [] };
        if (window.RAB.product === 'Bamboo') workAroundBamboo();
        return true;
    }

    if (!apply()) {
        if (window.jQuery) window.jQuery(apply);
        else document.addEventListener('DOMContentLoaded', apply);
    }
})();
