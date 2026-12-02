import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/supabase", () => ({
  currentUserId: vi.fn(async () => "user-1"),
  supabaseAdmin: vi.fn(() => fakeDb()),
}));
vi.mock("@/lib/providers/kapso", () => ({
  connectPhoneNumber: vi.fn(),
  createWhatsAppSetupLink: vi.fn(),
  findCustomerPhoneNumber: vi.fn(),
  findKapsoCustomer: vi.fn(),
}));

import { currentUserId, supabaseAdmin } from "@/lib/supabase";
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

/** The fake admin client: connectPhoneNumber's queries are mocked away, so this stays a shell. */
function fakeDb() {
  return { from: vi.fn(() => ({})) };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(currentUserId).mockResolvedValue("user-1");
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
});
