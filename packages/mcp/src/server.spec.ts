import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { TOOLS } from "@livevariant/tools";
import { createServer, readServerUrl } from "./index.js";
import pkg from "@livevariant/mcp/package.json" with { type: "json" };

/**
 * Driven through a real MCP client over an in-memory transport, so what is
 * asserted is what a client actually sees: the advertised schemas, the
 * structured results, and the error shape.
 */
async function connect(fetchImpl?: typeof globalThis.fetch) {
  const server = createServer({
    serverUrl: "https://livevariant.link",
    assetUploadToken: "upload-secret",
    fetch:
      fetchImpl ??
      ((() => {
        throw new Error("unexpected network call");
      }) as unknown as typeof globalThis.fetch)
  });
  const client = new Client({ name: "test", version: "0" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport)
  ]);
  return client;
}

const A = "https://cdn.example.com/a.jpg";
const B = "https://cdn.example.com/b.jpg";

describe("LIVEVARIANT_SERVER_URL", () => {
  it("counts an empty value as unset", () => {
    expect(readServerUrl(undefined)).toBeUndefined();
    expect(readServerUrl("")).toBeUndefined();
    expect(readServerUrl("  ")).toBeUndefined();
  });

  it("refuses the placeholders directories print, and says what to do", () => {
    for (const value of [
      "YOUR_LIVEVARIANT_SERVER_URL",
      "<your-livevariant-server-url>",
      "ab.example.com",
      "localhost:8787",
      "https://"
    ]) {
      expect(() => readServerUrl(value)).toThrow(/Remove it to use the hosted/);
    }
  });

  it("keeps a real address", () => {
    expect(readServerUrl("https://ab.example.com")).toBe(
      "https://ab.example.com"
    );
    expect(readServerUrl("http://localhost:8787")).toBe(
      "http://localhost:8787"
    );
  });
});

describe("the MCP server's origins", () => {
  async function build(options: Parameters<typeof createServer>[0]) {
    const server = createServer(options);
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
    const built = await client.callTool({
      name: "build_test",
      arguments: { variants: [{ url: A }, { url: B }] }
    });
    return {
      client,
      out: built.structuredContent as {
        config: string;
        statsSecret: string;
        urls: { serve: string; manage: string };
      }
    };
  }

  it("hands out a results link on the domain that serves the dashboard", async () => {
    // Both links were once made from the serving domain, whose copy of the
    // results page has no sign-in, so the test could not be claimed there.
    const { out } = await build({});
    expect(out.urls.serve).toBe(`https://livevariant.link/s/${out.config}`);
    expect(out.urls.manage).toContain("https://livevariant.com/manage/");
  });

  it("names the tag on the same domain as the links it has to decorate", async () => {
    // The tag only swaps in images whose URL is on the tag's own origin, so
    // a .com tag beside .link images leaves them blank.
    const { client } = await build({});
    const { resources } = await client.listResources();
    const skill = resources.find(r => r.name === "skill")!;
    const read = await client.readResource({ uri: skill.uri });
    const text = (read.contents[0] as { text: string }).text;
    expect(text).toContain("https://livevariant.link/sdk.js");
    expect(text).not.toContain("https://livevariant.com/sdk.js");
    expect(text).toContain("https://livevariant.com/api/v1/");
  });

  it("reads results from either hosted domain, and asks only the dashboard", async () => {
    const calls: string[] = [];
    const { client, out } = await build({
      fetch: (async (url: string) => {
        calls.push(String(url));
        return new Response("{}", { status: 401 });
      }) as unknown as typeof globalThis.fetch
    });
    for (const test of [out.urls.manage, out.urls.serve]) {
      const result = await client.callTool({
        name: "get_stats",
        arguments: { test, statsSecret: out.statsSecret }
      });
      expect(JSON.stringify(result.content)).toContain(
        "rejected that stats secret"
      );
    }
    expect(calls).toHaveLength(2);
    for (const url of calls) {
      expect(url).toContain("https://livevariant.com/stats/");
    }
  });

  it("uses one origin for everything when a self-hoster names one", async () => {
    const { out } = await build({ serverUrl: "https://ab.internal" });
    expect(out.urls.serve).toBe(`https://ab.internal/s/${out.config}`);
    expect(out.urls.manage).toContain("https://ab.internal/manage/");
  });
});

describe("the MCP server", () => {
  it("reports the package's real version in the handshake", async () => {
    // Hardcoded, this said 0.0.1 forever while releases moved all five
    // packages in lockstep and the server card next door told the truth.
    const client = await connect();
    const info = client.getServerVersion();
    expect(info?.name).toBe("livevariant");
    expect(info?.version).toBe(pkg.version);
    expect(info?.version).not.toBe("0.0.1");
  });

  it("advertises exactly the shared registry", async () => {
    // If these ever diverge, the SKILL and the OpenAPI document are
    // documenting a server that does not exist.
    const client = await connect();
    const { tools } = await client.listTools();
    // No accounts capability on this server, so account-scoped tools
    // are deliberately absent.
    expect(tools.map(t => t.name).sort()).toEqual(
      TOOLS.filter(t => t.scope !== "account")
        .map(t => t.name)
        .sort()
    );
  });

  it("gives every tool a title, description and schemas", async () => {
    // Connector directories reject tools without a title, and a model
    // picks tools on the description alone.
    const client = await connect();
    const { tools } = await client.listTools();
    for (const tool of tools) {
      expect(tool.title ?? tool.annotations?.title).toBeTruthy();
      expect(tool.description?.length ?? 0).toBeGreaterThan(80);
      expect(tool.inputSchema.type).toBe("object");
      expect(tool.outputSchema).toBeTruthy();
    }
  });

  it("does not advertise self-host-only knobs in MCP input schemas", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    const byName = new Map(tools.map(t => [t.name, t]));

    expect(byName.get("build_test")?.inputSchema.properties).not.toHaveProperty(
      "serverUrl"
    );
    expect(
      byName.get("upload_image")?.inputSchema.properties
    ).not.toHaveProperty("serverUrl");
    expect(
      byName.get("upload_image")?.inputSchema.properties
    ).not.toHaveProperty("uploadToken");
  });

  it("uses the runtime asset upload token without advertising it", async () => {
    let authorization: string | null = null;
    const client = await connect(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      expect(url).toBe("https://livevariant.link/assets");
      authorization = new Headers(init?.headers).get("authorization");
      return Response.json(
        {
          assetId: "a".repeat(64),
          url: "https://livevariant.link/a/" + "a".repeat(64),
          previewUrl:
            "https://livevariant.link/a/" + "a".repeat(64) + "?e=1&s=x",
          size: 4,
          contentType: "image/png"
        },
        { status: 201 }
      );
    });

    const result = await client.callTool({
      name: "upload_image",
      arguments: {
        data: btoa("fake"),
        contentType: "image/png"
      }
    });

    expect(result.isError).not.toBe(true);
    expect(authorization).toBe("Bearer upload-secret");
  });

  it("marks the read-only tools read-only and the rest honestly", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    const byName = new Map(tools.map(t => [t.name, t]));
    expect(byName.get("build_test")?.annotations?.readOnlyHint).toBe(false);
    expect(byName.get("build_test")?.annotations?.openWorldHint).toBe(false);
    // get_stats is the only one that leaves the process.
    expect(byName.get("get_stats")?.annotations?.openWorldHint).toBe(true);
  });

  it("returns a usable test through a real tool call", async () => {
    const client = await connect();
    const result = await client.callTool({
      name: "build_test",
      arguments: { variants: [{ url: A }, { url: B }] }
    });
    const out = result.structuredContent as Record<string, any>;
    expect(out.testId).toMatch(/^[0-9a-f]{64}$/);
    expect(out.urls.serve).toContain("https://livevariant.link/s/");
    expect(out.statsSecret).toBeTruthy();
    // Text content too, for clients that do not read structured output.
    expect((result.content as Array<{ text: string }>)[0].text).toContain(
      "testId"
    );
  });

  it("rejects arguments that do not fit the schema", async () => {
    const client = await connect();
    // One variant is not a test; the schema says min 2. The SDK reports
    // this as an error result rather than a thrown fault, which is what
    // lets the model read the complaint and fix its own call.
    const result = await client.callTool({
      name: "build_test",
      arguments: { variants: [{ url: A }] }
    });
    expect(result.isError).toBe(true);
    expect((result.content as Array<{ text: string }>)[0].text).toMatch(
      /expected array to have >=2 items/
    );
  });

  it("hands a fixable mistake back as a readable error, not a fault", async () => {
    // The model must be able to read this and correct itself, which a
    // thrown protocol error would not allow.
    const client = await connect();
    const result = await client.callTool({
      name: "inspect_test",
      arguments: { test: "definitely-not-a-config" }
    });
    expect(result.isError).toBe(true);
    expect((result.content as Array<{ text: string }>)[0].text).toMatch(
      /not a LiveVariant test/
    );
  });

  it("serves the full skill as a readable resource", async () => {
    // An MCP-only install (no plugin, no skills directory, possibly no
    // way to fetch a URL) still gets the complete recipe document the
    // server's instructions point at, over the protocol itself.
    const client = await connect();
    const { resources } = await client.listResources();
    const skill = resources.find(r => r.name === "skill");
    expect(skill).toBeTruthy();
    expect(skill!.uri).toBe(
      "https://livevariant.link/skills/livevariant/SKILL.md"
    );
    const read = await client.readResource({ uri: skill!.uri });
    const text = (read.contents[0] as { text: string }).text;
    expect(text).toContain("# LiveVariant");
    expect(text).toContain("build_test");
    // Rendered against THIS deployment, so a self-host describes itself.
    expect(text).toContain("https://livevariant.link/api/v1/");
  });

  it("carries a stats fetch all the way through", async () => {
    const body = {
      testId: "a".repeat(64),
      totalAssignments: 4000,
      combinations: [
        {
          cell: 0,
          choice: ["control"],
          pulls: 2000,
          conversions: 100,
          rewardTotal: 100,
          conversionRate: 0.05
        },
        {
          cell: 1,
          choice: ["variant"],
          pulls: 2000,
          conversions: 180,
          rewardTotal: 180,
          conversionRate: 0.09
        }
      ],
      slots: {
        main: [
          {
            name: "control",
            pulls: 2000,
            conversions: 100,
            conversionRate: 0.05
          },
          {
            name: "variant",
            pulls: 2000,
            conversions: 180,
            conversionRate: 0.09
          }
        ]
      },
      buckets: {},
      bySignal: {},
      excluded: { total: 0, bySource: 0, byWindow: 0 }
    };
    const fetchImpl = (async () =>
      new Response(JSON.stringify(body), {
        headers: { "content-type": "application/json" }
      })) as unknown as typeof globalThis.fetch;
    const client = await connect(fetchImpl);

    const built = (
      await client.callTool({
        name: "build_test",
        arguments: { variants: [{ url: A }, { url: B }] }
      })
    ).structuredContent as Record<string, any>;

    const stats = (
      await client.callTool({
        name: "get_stats",
        arguments: { test: built.config, statsSecret: built.statsSecret }
      })
    ).structuredContent as Record<string, any>;

    expect(stats.decision.leader).toBe("variant");
    expect(stats.combinations[1].probabilityBest).toBeGreaterThan(0.99);
  });
});
