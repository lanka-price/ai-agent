import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { createLankaPriceMcpServer } from "../../src/mcp/official.js";

describe("official MCP SDK", () => {
  it("initializes, lists tools, and calls the real read-only service", async () => {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createLankaPriceMcpServer();
    const client = new Client({ name: "lanka-price-test", version: "1.0.0" });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const listed = await client.listTools();
    expect(listed.tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(["get_current_price", "get_price_history", "get_data_coverage"]));
    const called = await client.callTool({
      name: "get_current_price",
      arguments: { product: "Tomato", market: "Dambulla", source: "HARTI", priceType: "wholesale", unit: "Rs/kg" },
    });
    const first = called.content[0];
    expect(first.type).toBe("text");
    if (first.type === "text") {
      const result = JSON.parse(first.text);
      expect(result.found).toBe(true);
      expect(result.data.sourcePdf).toBeTruthy();
    }
    await client.close();
    await server.close();
  }, 30_000);
});
