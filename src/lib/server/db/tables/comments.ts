import { index, integer, pgTable, serial, text, timestamp } from 'drizzle-orm/pg-core';
import { posts } from './content.ts';
import { users } from './identity.ts';

export const comments = pgTable(
	'comments',
	{
		id: serial('id').primaryKey(),
		postId: integer('post_id')
			.notNull()
			.references(() => posts.id, { onDelete: 'cascade' }),
		parentId: integer('parent_id'),
		authorName: text('author_name'),
		authorEmail: text('author_email'),
		authorUrl: text('author_url'),
		userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
		content: text('content').notNull(),
		contentHtml: text('content_html'),
		status: text('status').default('pending'),
		upvotes: integer('upvotes').default(0),
		downvotes: integer('downvotes').default(0),
		ip: text('ip'),
		userAgent: text('user_agent'),
		editedAt: timestamp('edited_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow()
	},
	(t) => [
		index('comments_post_id_idx').on(t.postId),
		index('comments_parent_id_idx').on(t.parentId),
		index('comments_status_idx').on(t.status),
		index('comments_created_at_idx').on(t.createdAt)
	]
);

// Keep index re-exportable for consumers importing from this domain module.
export { index };
