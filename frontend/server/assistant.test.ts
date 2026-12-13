import { describe, expect, it, vi } from "vitest";

import { draftBatch, type Model, MODEL } from "./assistant.js";

const ask = {
  text: "Pay my designers 600 each",
  team: [
    { id: "a", name: "Ada", role: "designer" },
    { id: "b", name: "Bayo", role: "designer" },
  ],
};

/** A stand-in for the API that answers with `parsed`. */
const model = (parsed: unknown, { status = "completed", refusal = false } = {}) => {
  const output = refusal ? [{ type: "message", content: [{ type: "refusal", refusal: "No." }] }] : [];
  const parse = vi.fn(async () => ({ status, output, output_parsed: parsed }));
  return { client: { responses: { parse } } as unknown as Model, parse };
};

describe("drafting a batch", () => {
  it("asks for a schema-bound answer and keeps only what checks out", async () => {
    const { client, parse } = model({
      days: 30,
      notes: "Monthly.",
      payments: [
        { id: "a", amount: "600" },
        { id: "a", amount: "600" },
        { id: "someone-else", amount: "600" },
        { id: "b", amount: "-5" },
      ],
    });
    const draft = await draftBatch(client, ask);
    expect(draft.payments).toEqual([{ id: "a", amount: "600" }]);
    expect(draft.notes).toContain("3 payment(s) were left out");

    const sent = (parse.mock.calls[0] as unknown as [any])[0];
    expect(sent.model).toBe(MODEL);
    expect(sent.text.format.type).toBe("json_schema");
    expect(sent.store).toBe(false);
    expect(sent.input).toContain("Ada");
  });

  it("does not use a refused or cut-off answer", async () => {
    await expect(draftBatch(model(null, { refusal: true }).client, ask)).rejects.toThrow("declined");
    await expect(draftBatch(model({ payments: [] }, { status: "incomplete" }).client, ask)).rejects.toThrow("usable");
  });
});
