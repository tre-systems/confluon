import assert from "node:assert/strict";
import test from "node:test";
import {
  isLocalMonitoringHost,
  scrubBreadcrumb,
  scrubEvent,
  scrubUrl,
  shouldInitializeMonitoring,
} from "../web/monitoring.js";

test("scrubUrl removes score query strings and fragments", () => {
  assert.equal(
    scrubUrl("https://confluon.com/?seed=153812312&tone=72#panel"),
    "https://confluon.com/",
  );
  assert.equal(
    scrubUrl("/field?seed=42#section"),
    "https://confluon.invalid/field",
  );
  assert.equal(scrubUrl(""), "");
});

test("scrubEvent strips private request, user, extra, and span details", () => {
  const scrubbed = scrubEvent({
    request: {
      url: "https://confluon.com/?seed=424242&level=74#top",
      query_string: "seed=424242",
      cookies: "session=secret",
      data: { note: "private" },
      headers: {
        Authorization: "Bearer token",
        Cookie: "a=b",
        Accept: "text/html",
      },
    },
    transaction: "https://confluon.com/?seed=424242",
    spans: [
      {
        description: "https://confluon.com/sound?seed=424242",
        data: {
          url: "https://confluon.com/field?seed=424242",
          from: "/?seed=1",
          to: "/privacy?ref=home#top",
          location: "https://confluon.com/?seed=9",
          status: 200,
        },
      },
    ],
    user: { id: "123", ip_address: "127.0.0.1" },
    extra: { raw: "should-not-send" },
    tags: { renderer: "webgpu" },
  });

  assert.equal(scrubbed.request.url, "https://confluon.com/");
  assert.equal("query_string" in scrubbed.request, false);
  assert.equal("cookies" in scrubbed.request, false);
  assert.equal("data" in scrubbed.request, false);
  assert.equal(scrubbed.request.headers.Authorization, "[Filtered]");
  assert.equal(scrubbed.request.headers.Cookie, "[Filtered]");
  assert.equal(scrubbed.request.headers.Accept, "text/html");
  assert.equal(scrubbed.transaction, "https://confluon.com/");
  assert.equal(scrubbed.spans[0].description, "https://confluon.com/sound");
  assert.equal(scrubbed.spans[0].data.url, "https://confluon.com/field");
  assert.equal(scrubbed.spans[0].data.from, "https://confluon.invalid/");
  assert.equal(scrubbed.spans[0].data.to, "https://confluon.invalid/privacy");
  assert.equal(scrubbed.spans[0].data.location, "https://confluon.com/");
  assert.equal(scrubbed.spans[0].data.status, 200);
  assert.equal("user" in scrubbed, false);
  assert.equal("extra" in scrubbed, false);
  assert.deepEqual(scrubbed.tags, { renderer: "webgpu", app: "confluon" });
});

test("scrubBreadcrumb strips query strings and fragments from navigation URLs", () => {
  const breadcrumb = scrubBreadcrumb({
    category: "navigation",
    data: {
      url: "https://confluon.com/?seed=1",
      from: "/?seed=1#a",
      to: "/engineering?seed=2#b",
    },
  });
  assert.deepEqual(breadcrumb.data, {
    url: "https://confluon.com/",
    from: "https://confluon.invalid/",
    to: "https://confluon.invalid/engineering",
  });
});

test("shouldInitializeMonitoring skips local loopback origins and missing DSNs", () => {
  assert.equal(isLocalMonitoringHost("127.0.0.1"), true);
  assert.equal(isLocalMonitoringHost("localhost"), true);
  assert.equal(isLocalMonitoringHost("[::1]"), true);
  assert.equal(isLocalMonitoringHost("dev.localhost"), true);
  assert.equal(isLocalMonitoringHost("confluon.tre.systems"), false);

  const config = { sentryDsn: "https://public@o1.ingest.de.sentry.io/1" };
  assert.equal(
    shouldInitializeMonitoring(config, { protocol: "http:", hostname: "127.0.0.1" }),
    false,
  );
  assert.equal(
    shouldInitializeMonitoring(config, { protocol: "http:", hostname: "localhost" }),
    false,
  );
  assert.equal(
    shouldInitializeMonitoring(config, { protocol: "file:", hostname: "" }),
    false,
  );
  assert.equal(
    shouldInitializeMonitoring({ sentryDsn: "" }, { protocol: "https:", hostname: "confluon.tre.systems" }),
    false,
  );
  assert.equal(
    shouldInitializeMonitoring(config, { protocol: "https:", hostname: "confluon.tre.systems" }),
    true,
  );
});
