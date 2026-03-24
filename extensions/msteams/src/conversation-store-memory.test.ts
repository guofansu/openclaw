import { describe, expect, it } from "vitest";
import { createMSTeamsConversationStoreMemory } from "./conversation-store-memory.js";

describe("createMSTeamsConversationStoreMemory", () => {
  it("upserts, lists, removes, and resolves users by both AAD and Bot Framework ids", async () => {
    const store = createMSTeamsConversationStoreMemory([
      {
        conversationId: "conv-a",
        reference: {
          conversation: { id: "conv-a" },
          user: { id: "user-a", aadObjectId: "aad-a", name: "Alice" },
        },
      },
    ]);

    await store.upsert("conv-b", {
      conversation: { id: "conv-b" },
      user: { id: "user-b", aadObjectId: "aad-b", name: "Bob" },
    });

    await expect(store.get("conv-a")).resolves.toEqual({
      conversation: { id: "conv-a" },
      user: { id: "user-a", aadObjectId: "aad-a", name: "Alice" },
    });

    await expect(store.list()).resolves.toEqual([
      {
        conversationId: "conv-a",
        reference: {
          conversation: { id: "conv-a" },
          user: { id: "user-a", aadObjectId: "aad-a", name: "Alice" },
        },
      },
      {
        conversationId: "conv-b",
        reference: {
          conversation: { id: "conv-b" },
          user: { id: "user-b", aadObjectId: "aad-b", name: "Bob" },
        },
      },
    ]);

    await expect(store.findByUserId("  aad-b  ")).resolves.toEqual({
      conversationId: "conv-b",
      reference: {
        conversation: { id: "conv-b" },
        user: { id: "user-b", aadObjectId: "aad-b", name: "Bob" },
      },
    });
    await expect(store.findByUserId("user-a")).resolves.toEqual({
      conversationId: "conv-a",
      reference: {
        conversation: { id: "conv-a" },
        user: { id: "user-a", aadObjectId: "aad-a", name: "Alice" },
      },
    });
    await expect(store.findByUserId("   ")).resolves.toBeNull();

    await expect(store.remove("conv-a")).resolves.toBe(true);
    await expect(store.get("conv-a")).resolves.toBeNull();
    await expect(store.remove("missing")).resolves.toBe(false);
  });

  it("findByUserId prefers personal conversation over group/channel (#51947)", async () => {
    const store = createMSTeamsConversationStoreMemory([
      {
        conversationId: "19:group@thread.tacv2",
        reference: {
          conversation: { id: "19:group@thread.tacv2", conversationType: "groupChat" },
          user: { id: "user-x", aadObjectId: "aad-x", name: "Xavier" },
        },
      },
      {
        conversationId: "a:1dm_personal",
        reference: {
          conversation: { id: "a:1dm_personal", conversationType: "personal" },
          user: { id: "user-x", aadObjectId: "aad-x", name: "Xavier" },
        },
      },
      {
        conversationId: "19:channel@thread.tacv2",
        reference: {
          conversation: { id: "19:channel@thread.tacv2", conversationType: "channel" },
          user: { id: "user-x", aadObjectId: "aad-x", name: "Xavier" },
        },
      },
    ]);

    const found = await store.findByUserId("aad-x");
    expect(found).not.toBeNull();
    expect(found!.conversationId).toBe("a:1dm_personal");
    expect(found!.reference.conversation?.conversationType).toBe("personal");
  });

  it("findByUserId falls back to first match when no personal conversation exists", async () => {
    const store = createMSTeamsConversationStoreMemory([
      {
        conversationId: "19:group-a@thread.tacv2",
        reference: {
          conversation: { id: "19:group-a@thread.tacv2", conversationType: "groupChat" },
          user: { id: "user-y", aadObjectId: "aad-y", name: "Yara" },
        },
      },
      {
        conversationId: "19:group-b@thread.tacv2",
        reference: {
          conversation: { id: "19:group-b@thread.tacv2", conversationType: "groupChat" },
          user: { id: "user-y", aadObjectId: "aad-y", name: "Yara" },
        },
      },
    ]);

    const found = await store.findByUserId("aad-y");
    expect(found).not.toBeNull();
    // Falls back to first match when no personal conversation exists
    expect(found!.conversationId).toBe("19:group-a@thread.tacv2");
  });

  it("findByUserId still works for single-conversation users", async () => {
    const store = createMSTeamsConversationStoreMemory([
      {
        conversationId: "a:1only_dm",
        reference: {
          conversation: { id: "a:1only_dm", conversationType: "personal" },
          user: { id: "user-z", aadObjectId: "aad-z", name: "Zara" },
        },
      },
    ]);

    const found = await store.findByUserId("aad-z");
    expect(found).not.toBeNull();
    expect(found!.conversationId).toBe("a:1only_dm");
  });

  it("findByUserId matches personal conversation type case-insensitively", async () => {
    const store = createMSTeamsConversationStoreMemory([
      {
        conversationId: "19:group@thread.tacv2",
        reference: {
          conversation: { id: "19:group@thread.tacv2", conversationType: "groupChat" },
          user: { id: "user-ci", aadObjectId: "aad-ci", name: "CaseUser" },
        },
      },
      {
        conversationId: "a:1dm_Personal",
        reference: {
          conversation: { id: "a:1dm_Personal", conversationType: "Personal" },
          user: { id: "user-ci", aadObjectId: "aad-ci", name: "CaseUser" },
        },
      },
    ]);

    const found = await store.findByUserId("aad-ci");
    expect(found).not.toBeNull();
    expect(found!.conversationId).toBe("a:1dm_Personal");
  });
});
