import { describe, it, expect, vi, beforeEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

vi.mock("../providers/instagram", () => ({ syncInstagram: vi.fn() }));
vi.mock("../providers/wechat", () => ({ syncWeChat: vi.fn() }));

import { syncInstagram } from "../providers/instagram";
import { syncWeChat } from "../providers/wechat";
import { syncAll, type ConnectionRow } from "./syncAll";

/**
 * The 60 s per-connection throttle — and WeChat's exemption. WeChat is
 * exempt because its empty poll still stamps last_synced_at (nothing new
 * means the sync ran), so throttling it would silently skip her "Sync now"
 * a minute after an empty poll. All ids are made up.
 */

const mockInstagram = vi.mocked(syncInstagram);
const mockWeChat = vi.mocked(syncWeChat);

const connection = (provider: string, lastSyncedAt: string | null): ConnectionRow => ({
  id: `conn-${provider}`,
  user_id: "user-1",
  provider,
  display_name: null,
  external_account_id: `ext-${provider}`,
  token_encrypted: "made-up",
  sync_cursor: null,
  last_synced_at: lastSyncedAt,
});

const tenSecondsAgo = () => new Date(Date.now() - 10_000).toISOString();

beforeEach(() => {
  mockInstagram.mockReset().mockResolvedValue({ newConversations: 0, newMessages: 0 });
  mockWeChat.mockReset().mockResolvedValue({ newItems: 0 });
});

describe("syncAll", () => {
  it("a WeChat connection synced 10 s ago is still polled (no 60 s throttle for WeChat)", async () => {
    const rows = [connection("wechat", tenSecondsAgo())];
    const results = await syncAll({} as SupabaseClient, rows);
    expect(mockWeChat).toHaveBeenCalledTimes(1);
    expect(results).toEqual([{ provider: "wechat", ok: true, newItems: 0 }]);
  });

  it("an Instagram connection synced 10 s ago is skipped until 60 s pass", async () => {
    const rows = [connection("instagram", tenSecondsAgo())];
    const results = await syncAll({} as SupabaseClient, rows);
    expect(mockInstagram).not.toHaveBeenCalled();
    expect(results).toEqual([{ provider: "instagram", ok: true }]);
  });

  it("Instagram is polled again once the 60 s window is over", async () => {
    const rows = [connection("instagram", new Date(Date.now() - 61_000).toISOString())];
    await syncAll({} as SupabaseClient, rows);
    expect(mockInstagram).toHaveBeenCalledTimes(1);
  });

  it("a never-synced connection of any provider is polled", async () => {
    await syncAll({} as SupabaseClient, [connection("wechat", null), connection("instagram", null)]);
    expect(mockWeChat).toHaveBeenCalledTimes(1);
    expect(mockInstagram).toHaveBeenCalledTimes(1);
  });
});
