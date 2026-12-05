import { z } from "zod";

export const NOTE_TAGS = ["sales", "followup", "pricing", "general"] as const;

export const NoteTagSchema = z
  .enum(NOTE_TAGS)
  .describe("Category tag for the account note: sales, followup, pricing, or general.");

export type NoteTag = z.infer<typeof NoteTagSchema>;

export const NoteSchema = z.object({
  id: z.string(),
  account: z.string(),
  title: z.string(),
  body: z.string(),
  tag: NoteTagSchema,
  createdAt: z.string(),
});

export type Note = z.infer<typeof NoteSchema>;

export const NoteSummarySchema = z.object({
  id: z.string(),
  account: z.string(),
  title: z.string(),
  tag: NoteTagSchema,
  createdAt: z.string(),
  preview: z.string(),
});

export type NoteSummary = z.infer<typeof NoteSummarySchema>;

const KEY_PREFIX = "note:";

function keyFor(id: string): string {
  return `${KEY_PREFIX}${id}`;
}

function makePreview(body: string): string {
  const collapsed = body.replace(/\s+/g, " ").trim();
  return collapsed.length <= 100 ? collapsed : `${collapsed.slice(0, 97)}...`;
}

export async function createNote(
  kv: KVNamespace,
  input: { account: string; title: string; body: string; tag: NoteTag }
): Promise<Note> {
  const id = `note_${crypto.randomUUID().slice(0, 8)}`;
  const note: Note = {
    id,
    account: input.account,
    title: input.title,
    body: input.body,
    tag: input.tag,
    createdAt: new Date().toISOString(),
  };

  const metadata: NoteSummary = {
    id: note.id,
    account: note.account,
    title: note.title,
    tag: note.tag,
    createdAt: note.createdAt,
    preview: makePreview(note.body),
  };

  await kv.put(keyFor(id), JSON.stringify(note), { metadata });
  return note;
}

export async function getNote(
  kv: KVNamespace,
  id: string
): Promise<Note | null> {
  const raw = await kv.get(keyFor(id));
  if (!raw) return null;
  const parsed = NoteSchema.safeParse(JSON.parse(raw));
  return parsed.success ? parsed.data : null;
}

export async function listNotes(
  kv: KVNamespace,
  options: {
    tag?: NoteTag;
    account?: string;
    limit: number;
    cursor?: string;
  }
): Promise<{ notes: NoteSummary[]; nextCursor: string | null }> {
  const listed = await kv.list<NoteSummary>({
    prefix: KEY_PREFIX,
    limit: options.limit,
    cursor: options.cursor,
  });

  const accountNeedle = options.account?.toLowerCase();
  const summaries: NoteSummary[] = [];

  for (const key of listed.keys) {
    let summary = key.metadata;
    if (!summary) {
      const note = await getNote(kv, key.name.slice(KEY_PREFIX.length));
      if (!note) continue;
      summary = {
        id: note.id,
        account: note.account,
        title: note.title,
        tag: note.tag,
        createdAt: note.createdAt,
        preview: makePreview(note.body),
      };
    }

    if (options.tag && summary.tag !== options.tag) continue;
    if (
      accountNeedle &&
      !summary.account.toLowerCase().includes(accountNeedle)
    ) {
      continue;
    }

    summaries.push(summary);
  }

  summaries.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  return {
    notes: summaries,
    nextCursor: listed.list_complete ? null : listed.cursor,
  };
}

export async function deleteNote(
  kv: KVNamespace,
  id: string
): Promise<Note | null> {
  const existing = await getNote(kv, id);
  if (!existing) return null;
  await kv.delete(keyFor(id));
  return existing;
}
