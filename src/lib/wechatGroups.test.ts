import { describe, expect, it } from "vitest";
import { groupNotes, shortSender, type GroupableItem } from "./wechatGroups";

const item = (over: Partial<GroupableItem> & { id: string; created_at: string }): GroupableItem => ({
  connection_id: "c1",
  sender: "wx-a@im.wechat",
  kind: "text",
  masked_text: `text ${over.id}`,
  ...over,
});

describe("groupNotes", () => {
  it("puts every item from one sender on one card, oldest first", () => {
    const groups = groupNotes([
      item({ id: "i3", created_at: "2026-12-05T10:03:00Z" }),
      item({ id: "i1", created_at: "2026-12-05T10:01:00Z" }),
      item({ id: "i2", created_at: "2026-12-05T10:02:00Z" }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({
      id: "i3",
      itemIds: ["i1", "i2", "i3"],
      count: 3,
      sender: "wx-a@im.wechat",
      createdAt: "2026-12-05T10:03:00Z",
      preview: ["text i1", "text i2", "text i3"],
    });
  });

  it("separates senders, and the same sender on two connections", () => {
    const groups = groupNotes([
      item({ id: "a1", created_at: "2026-12-05T10:00:00Z" }),
      item({ id: "b1", created_at: "2026-12-05T11:00:00Z", sender: "wx-b@im.wechat" }),
      item({ id: "a2", created_at: "2026-12-05T09:00:00Z", connection_id: "c2" }),
    ]);
    expect(groups.map((g) => g.itemIds)).toEqual([["b1"], ["a1"], ["a2"]]);
  });

  it("items saved before the sender column group per connection", () => {
    const groups = groupNotes([
      item({ id: "o1", created_at: "2026-12-01T10:00:00Z", sender: null }),
      item({ id: "o2", created_at: "2026-12-01T11:00:00Z", sender: undefined }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].sender).toBeNull();
    expect(groups[0].itemIds).toEqual(["o1", "o2"]);
  });

  it("preview: the 3 newest items, 120 characters each, empty ones dropped", () => {
    const long = "x".repeat(200);
    const groups = groupNotes([
      item({ id: "p1", created_at: "2026-12-05T10:01:00Z" }),
      item({ id: "p2", created_at: "2026-12-05T10:02:00Z", masked_text: long }),
      item({ id: "p3", created_at: "2026-12-05T10:03:00Z", masked_text: "  " }),
      item({ id: "p4", created_at: "2026-12-05T10:04:00Z" }),
    ]);
    expect(groups[0].preview).toEqual(["x".repeat(120), "text p4"]);
    expect(groups[0].count).toBe(4);
  });

  it("kind is image only when every item is a screenshot", () => {
    expect(groupNotes([item({ id: "s1", created_at: "1", kind: "image" })])[0].kind).toBe("image");
    expect(
      groupNotes([item({ id: "s1", created_at: "1", kind: "image" }), item({ id: "s2", created_at: "2" })])[0].kind
    ).toBe("text");
  });

  it("no items, no cards", () => {
    expect(groupNotes([])).toEqual([]);
  });
});

describe("shortSender", () => {
  it("keeps short ids and tails long ones", () => {
    expect(shortSender(null)).toBe("");
    expect(shortSender("abc@im.wechat")).toBe("abc");
    expect(shortSender("o9cq800abcdef1234@im.wechat")).toBe("…1234");
  });
});
