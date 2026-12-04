import {
	bigserial,
	index,
	integer,
	jsonb,
	pgTable,
	primaryKey,
	serial,
	text,
	timestamp,
	varchar
} from 'drizzle-orm/pg-core';
import { user } from '../auth.schema.ts';

export interface MediaVariantRecord {
	width: number;
	height: number;
	url: string;
	pathname: string;
	/** Absent = a width variant (key is the width, e.g. "800"). `'crop'` = a fixed-ratio SEO crop (key `crop-16x9`), never part of a srcset. */
	kind?: 'crop';
	aspect?: '16x9' | '4x3' | '1x1';
}

export const media = pgTable(
	'media',
	{
		id: text('id').primaryKey(),
		filename: text('filename').notNull(),
		slug: varchar('slug', { length: 255 }).notNull().unique(),
		mimeType: text('mime_type').notNull(),
		sizeBytes: integer('size_bytes').notNull(),
		width: integer('width'),
		height: integer('height'),
		title: text('title').notNull().default(''),
		altText: text('alt_text').notNull().default(''),
		description: text('description').notNull().default(''),
		caption: text('caption').notNull().default(''),
		folder: text('folder').notNull().default(''),
		blobUrl: text('blob_url').notNull(),
		blobPathname: text('blob_pathname').notNull(),
		variantsJson: jsonb('variants_json').$type<Record<string, MediaVariantRecord>>(),
		deletedAt: timestamp('deleted_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [
		index('media_deleted_created_idx').on(table.deletedAt, table.createdAt),
		index('media_folder_idx').on(table.folder),
		index('media_mime_type_idx').on(table.mimeType)
	]
);

export const mediaFolders = pgTable('media_folders', {
	id: serial('id').primaryKey(),
	name: text('name').notNull().unique(),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
});

export const auditLog = pgTable(
	'audit_log',
	{
		id: serial('id').primaryKey(),
		at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
		actorUserId: text('actor_user_id').references(() => user.id, { onDelete: 'set null' }),
		action: text('action').notNull(),
		entityType: text('entity_type').notNull(),
		entityId: text('entity_id').notNull(),
		summary: jsonb('summary').$type<Record<string, unknown>>().notNull().default({})
	},
	(table) => [index('audit_log_entity_idx').on(table.entityType, table.entityId, table.at)]
);

export const rateLimits = pgTable('rate_limits', {
	key: text('key').primaryKey(),
	count: integer('count').notNull().default(1),
	resetAt: timestamp('reset_at', { withTimezone: true }).notNull()
});

export const pageViews = pgTable(
	'page_views',
	{
		id: serial('id').primaryKey(),
		path: text('path').notNull(),
		referrer: text('referrer'),
		userAgent: text('user_agent'),
		sessionId: text('session_id'),
		country: text('country'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [
		index('page_views_path_idx').on(table.path, table.createdAt),
		index('page_views_created_at_idx').on(table.createdAt),
		index('page_views_session_id_idx').on(table.sessionId),
		index('page_views_country_idx').on(table.country),
		index('page_views_referrer_idx').on(table.referrer)
	]
);

export const clickEvents = pgTable(
	'click_events',
	{
		id: bigserial('id', { mode: 'bigint' }).primaryKey(),
		sourcePath: text('source_path').notNull(),
		targetPath: text('target_path').notNull(),
		targetHost: text('target_host'),
		linkText: text('link_text'),
		sessionId: text('session_id'),
		userAgent: text('user_agent'),
		country: text('country'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(t) => [
		index('click_events_created_at_idx').on(t.createdAt),
		index('click_events_target_path_idx').on(t.targetPath),
		index('click_events_source_path_idx').on(t.sourcePath),
		index('click_events_session_id_idx').on(t.sessionId)
	]
);

export const clickEventsHourly = pgTable(
	'click_events_hourly',
	{
		hourBucket: timestamp('hour_bucket', { withTimezone: true }).notNull(),
		sourcePath: text('source_path').notNull(),
		targetPath: text('target_path').notNull(),
		clicks: integer('clicks').notNull().default(0),
		uniques: integer('uniques').notNull().default(0)
	},
	(t) => [
		primaryKey({ columns: [t.hourBucket, t.sourcePath, t.targetPath] }),
		index('click_events_hourly_bucket_idx').on(t.hourBucket)
	]
);

export type ClickEvent = typeof clickEvents.$inferSelect;
export type NewClickEvent = typeof clickEvents.$inferInsert;
export type ClickEventHourly = typeof clickEventsHourly.$inferSelect;
export type NewClickEventHourly = typeof clickEventsHourly.$inferInsert;
export type Media = typeof media.$inferSelect;
export type NewMedia = typeof media.$inferInsert;
export type PageView = typeof pageViews.$inferSelect;
export type NewPageView = typeof pageViews.$inferInsert;
