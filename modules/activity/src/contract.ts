import { component, defineContract } from "@hakeee/module-host";
import { automateCommand, automationQuery } from "@hakeee/module-kit/automation";
import { contextQuery } from "@hakeee/module-kit/knowledge";
import { z } from "zod";

/** A record another module owns, `type:id` (`client:4`, `task:12`). */
export const target = z
  .string()
  .regex(/^[a-z][a-z0-9-]*:[^\s:]+$/)
  .max(120);

export const commentDto = z.object({
  id: z.number(),
  target: z.string(),
  /** The comment it answers (one level: replies don't have replies). */
  parentId: z.number().nullable(),
  authorId: z.number().nullable(),
  /** Plain text; mentions appear in it as `@Name`. */
  text: z.string(),
  /** The people mentioned, who were notified. */
  mentions: z.array(z.number()),
  createdAt: z.string(),
  editedAt: z.string().nullable(),
});
export type Comment = z.infer<typeof commentDto>;

/** One line of a record's history: a comment, or something a module did to it. */
export const feedItemDto = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("comment"), at: z.string(), comment: commentDto }),
  z.object({
    kind: z.literal("event"),
    at: z.string(),
    id: z.number(),
    /** `module.event` (`notes.added`). */
    source: z.string(),
    /** What happened, in the caller's language. */
    text: z.string(),
    actorId: z.number().nullable(),
  }),
]);
export type FeedItem = z.infer<typeof feedItemDto>;

/** Props of a record's discussion: comments with replies and @mentions. */
export interface CommentsProps {
  /** The record, `type:id`. The app's access rule for the type decides who reads and writes. */
  target: string;
  /** Heading; default "Comments". */
  title?: string;
}

/** Props of a record's history: comments and what the modules did to it, newest first. */
export interface ActivityFeedProps {
  target: string;
  /** Heading; default "Activity". */
  title?: string;
  /** Show the comment box at the top. Default true. */
  composer?: boolean;
}

const text = z.string().trim().min(1).max(10_000);

/**
 * Comments on records other modules own, with one level of replies and
 * @mentions that notify the people mentioned (through the app's `notify`,
 * usually push's inbox), and a feed of what happened to a record: the
 * events of other modules the app maps to it (`notes.added` → the note's
 * target), shown with the comments. People change their own comments;
 * `activity:manageAll` removes anyone's.
 */
export const activityContract = defineContract({
  id: "activity",
  version: 1,
  actions: ["manageAll"],
  queries: {
    /** A record's comments, oldest first (replies after their comment). */
    comments: { input: z.object({ target }), output: z.array(commentDto), vault: false },
    /** A record's history, newest first: comments (without replies) and module events. */
    feed: {
      input: z.object({ target, limit: z.number().int().min(1).max(200).optional(), language: z.string().max(5).optional() }),
      output: z.array(feedItemDto),
      vault: false,
    },
    /** Comments mentioning the caller, newest first, in this org. */
    mentions: { input: z.object({ limit: z.number().int().min(1).max(100).optional() }), output: z.array(commentDto), vault: false },
    /** For AI conversations: the latest comments on a record. */
    context: contextQuery,
    /** For rules: comments and mentions as triggers; commenting as an action. */
    automation: automationQuery,
  },
  commands: {
    comment: {
      input: z.object({ target, text, parentId: z.number().optional(), mentions: z.array(z.number()).max(50).optional() }),
      output: commentDto,
      vault: false,
    },
    edit: { input: z.object({ id: z.number(), text, mentions: z.array(z.number()).max(50).optional() }), output: commentDto, vault: false },
    remove: { input: z.object({ id: z.number() }), output: z.object({ removed: z.number() }), vault: false },
    automate: automateCommand,
  },
  components: {
    /** A record's discussion: comments, replies, @mentions. */
    Comments: component<CommentsProps>(),
    /** A record's history with a comment box: comments and what the modules did. */
    ActivityFeed: component<ActivityFeedProps>(),
  },
  events: {
    changed: { payload: z.object({ target: z.string() }), live: true, invalidates: ["comments", "feed", "mentions"] },
    /** Someone commented on a record (or replied). */
    commented: z.object({
      orgId: z.number(),
      commentId: z.number(),
      target: z.string(),
      targetType: z.string(),
      authorId: z.number(),
      text: z.string(),
      mentions: z.array(z.number()),
      at: z.number(),
    }),
    /** Someone was mentioned in a comment (once per person). */
    mentioned: z.object({
      orgId: z.number(),
      commentId: z.number(),
      target: z.string(),
      personId: z.number(),
      authorId: z.number(),
      text: z.string(),
      at: z.number(),
    }),
  },
});
