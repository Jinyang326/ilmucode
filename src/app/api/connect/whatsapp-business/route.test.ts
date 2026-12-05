import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/supabase", () => ({
  currentUserId: vi.fn(async () => "user-1"),
  supabaseAdmin: vi.fn(),
}));
vi.mock("@/lib/connectionOwner", () => ({ ownedByAnotherUser: vi.fn() }));
vi.mock("@/lib/providers/kapso", () => ({
  connectPhoneNumber: vi.fn(),
  createWhatsAppSetupLink: vi.fn(),
  findCustomerPhoneNumber: vi.fn(),
  findKapsoCustomer: vi.fn(),
}));

import { currentUserId, supabaseAdmin } from "@/lib/supabase";
import { ownedByAnotherUser } from "@/lib/connectionOwner";
import {
  connectPhoneNumber,
  createWhatsAppSetupLink,
  findCustomerPhoneNumber,
  findKapsoCustomer,
} from "@/lib/providers/kapso";
import { POST } from "./route";

const mockConnect = vi.mocked(connectPhoneNumber);
const mockSetupLink = vi.mocked(createWhatsAppSetupLink);
const mockFindNumber = vi.mocked(findCustomerPhoneNumber);
const mockFindCustomer = vi.mocked(findKapsoCustomer);
const mockOwned = vi.mocked(ownedByAnotherUser);

/** The fake admin client: connectPhoneNumber's queries are mocked away, so
 *  only the route's own reactivation update runs against it — recorded. */
function fakeDb(updateError: { message: string } | null = null) {
  const updates: { patch: Record<string, unknown>; filters: [string, unknown][] }[] = [];
  const db = {
    from: () => {
      const filters: [string, unknown][] = [];
      const obj: Record<string, unknown> = {
        update: (patch: Record<string, unknown>) => {
          updates.push({ patch, filters });
          return obj;
        },
        eq: (col: string, val: unknown) => (filters.push([col, val]), obj),
        neq: (col: string, val: unknown) => (filters.push([`${col}!=`, val]), obj),
        then: (onOk: (v: unknown) => void) =>
          Promise.resolve({ data: null, error: updateError }).then(onOk),
      };
      return obj;
    },
  };
  return { db: db as never, updates };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(currentUserId).mockResolvedValue("user-1");
  // her number by default: no other owner anywhere
  mockOwned.mockResolvedValue(false);
  // default: a db whose own update chain records and succeeds
  vi.mocked(supabaseAdmin).mockReturnValue(fakeDb().db);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("POST /api/connect/whatsapp-business", () => {
  it("picks up a number already connected in Kapso: connection + webhook, no setup link", async () => {
    mockFindCustomer.mockResolvedValue("kapso-cust-1");
    mockFindNumber.mockResolvedValue("pn-already");
    mockConnect.mockResolvedValue(undefined);

    const res = await POST();
    const body = (await res.json()) as { connected?: boolean; linkUrl?: string };

    expect(res.status).toBe(200);
    expect(body).toEqual({ connected: true });
    // the shared webhook path ran with the found ids
    expect(mockConnect).toHaveBeenCalledWith(expect.anything(), "pn-already", "kapso-cust-1");
    // no customer was created and no setup link requested
    expect(mockSetupLink).not.toHaveBeenCalled();
    expect(supabaseAdmin).toHaveBeenCalled();
  });

  it("no customer yet: answers a setup link as before", async () => {
    mockFindCustomer.mockResolvedValue(null);
    mockSetupLink.mockResolvedValue("https://setup.example.test/s/new");

    const res = await POST();
    const body = (await res.json()) as { connected?: boolean; linkUrl?: string };

    expect(res.status).toBe(200);
    expect(body).toEqual({ linkUrl: "https://setup.example.test/s/new" });
    expect(mockConnect).not.toHaveBeenCalled();
    expect(mockSetupLink).toHaveBeenCalledWith("user-1");
  });

  it("a customer with no WhatsApp number: also answers a setup link", async () => {
    mockFindCustomer.mockResolvedValue("kapso-cust-2");
    mockFindNumber.mockResolvedValue(null);
    mockSetupLink.mockResolvedValue("https://setup.example.test/s/other");

    const res = await POST();
    const body = (await res.json()) as { connected?: boolean; linkUrl?: string };

    expect(body).toEqual({ linkUrl: "https://setup.example.test/s/other" });
    expect(mockConnect).not.toHaveBeenCalled();
  });

  it("a Kapso API error answers 500 with the message", async () => {
    mockFindCustomer.mockRejectedValue(new Error("kapso is down"));
    const res = await POST();
    const body = (await res.json()) as { error?: string };
    expect(res.status).toBe(500);
    expect(body.error).toBe("kapso is down");
  });

  it("401 when not signed in", async () => {
    vi.mocked(currentUserId).mockResolvedValue(null);
    const res = await POST();
    expect(res.status).toBe(401);
  });

  it("connect twice: the second run reuses the found connection, no duplicate work", async () => {
    // findKapsoCustomer and findCustomerPhoneNumber are pure lookups, and
    // connectPhoneNumber is the shared step the webhook also runs: a second
    // POST simply repeats them, and the dedup lives in connectPhoneNumber
    // (a connection row for the number exists → only the webhook repair runs)
    mockFindCustomer.mockResolvedValue("kapso-cust-1");
    mockFindNumber.mockResolvedValue("pn-already");
    mockConnect.mockResolvedValue(undefined);

    await POST();
    const res = await POST();
    const body = (await res.json()) as { connected?: boolean };

    expect(body).toEqual({ connected: true });
    // both runs went through the shared step; no setup link either time
    expect(mockConnect).toHaveBeenCalledTimes(2);
    expect(mockSetupLink).not.toHaveBeenCalled();
  });

  it("a reconnect after a disconnect re-activates this user's revoked row for that number", async () => {
    const { db, updates } = fakeDb();
    vi.mocked(supabaseAdmin).mockReturnValue(db);
    mockFindCustomer.mockResolvedValue("kapso-cust-1");
    mockFindNumber.mockResolvedValue("pn-already");
    mockConnect.mockResolvedValue(undefined);

    const res = await POST();
    expect(res.status).toBe(200);

    expect(updates).toHaveLength(1);
    expect(updates[0].patch).toEqual({ status: "active" });
    // only HER revoked whatsapp_business row for this number — never
    // another user's, never a non-revoked row
    expect(updates[0].filters).toEqual([
      ["user_id", "user-1"],
      ["provider", "whatsapp_business"],
      ["external_account_id", "pn-already"],
      ["status", "revoked"],
    ]);
    // the shared repair step still ran after the reactivation
    expect(mockConnect).toHaveBeenCalledWith(expect.anything(), "pn-already", "kapso-cust-1");
  });

  it("the reactivation stays scoped when the route is called by another user", async () => {
    const { db, updates } = fakeDb();
    vi.mocked(supabaseAdmin).mockReturnValue(db);
    vi.mocked(currentUserId).mockResolvedValue("user-2");
    mockFindCustomer.mockResolvedValue("kapso-cust-2");
    mockFindNumber.mockResolvedValue("pn-already");
    mockConnect.mockResolvedValue(undefined);

    await POST();
    expect(updates[0].filters[0]).toEqual(["user_id", "user-2"]);
  });

  it("a failed reactivation answers 500 with the message, never connected: true", async () => {
    const { db } = fakeDb({ message: "made-up reactivation failure" });
    vi.mocked(supabaseAdmin).mockReturnValue(db);
    mockFindCustomer.mockResolvedValue("kapso-cust-1");
    mockFindNumber.mockResolvedValue("pn-already");

    const res = await POST();
    const body = (await res.json()) as { connected?: boolean; error?: string };

    expect(res.status).toBe(500);
    expect(body.connected).toBeUndefined();
    expect(body.error).toBe("made-up reactivation failure");
    // the shared repair step never ran on top of the failure
    expect(mockConnect).not.toHaveBeenCalled();
  });

  it("a number owned by another user answers 409, never connected: true, and nothing is written", async () => {
    const { db, updates } = fakeDb();
    vi.mocked(supabaseAdmin).mockReturnValue(db);
    mockFindCustomer.mockResolvedValue("kapso-cust-1");
    mockFindNumber.mockResolvedValue("pn-taken");
    mockOwned.mockResolvedValue(true);

    const res = await POST();
    const body = (await res.json()) as { connected?: boolean; error?: string };

    expect(res.status).toBe(409);
    expect(body.connected).toBeUndefined();
    expect(body.error).toBe("This WhatsApp number is already linked to another BriefCheck account.");
    // the ownership check ran with her id and the found number
    expect(mockOwned).toHaveBeenCalledWith(expect.anything(), "whatsapp_business", "pn-taken", "user-1");
    // no reactivation, no shared repair
    expect(updates).toHaveLength(0);
    expect(mockConnect).not.toHaveBeenCalled();
  });
  it("add: true always answers a fresh setup link, even with a number already connected", async () => {
    mockFindCustomer.mockResolvedValue("kapso-cust-1");
    mockFindNumber.mockResolvedValue("pn-already");
    mockSetupLink.mockResolvedValue("https://setup.example.test/s/second");

    const res = await POST({ json: () => Promise.resolve({ add: true }) } as unknown as Request);
    const body = (await res.json()) as { connected?: boolean; linkUrl?: string };

    expect(res.status).toBe(200);
    expect(body).toEqual({ linkUrl: "https://setup.example.test/s/second" });
    // the repair path is skipped: the first number is left as it is
    expect(mockFindCustomer).not.toHaveBeenCalled();
    expect(mockConnect).not.toHaveBeenCalled();
  });

  it("a body that is not JSON is the plain Connect", async () => {
    mockFindCustomer.mockResolvedValue(null);
    mockSetupLink.mockResolvedValue("https://setup.example.test/s/new");
    const res = await POST({ json: () => Promise.reject(new Error("no body")) } as unknown as Request);
    expect(res.status).toBe(200);
    expect(mockFindCustomer).toHaveBeenCalled();
  });
});
