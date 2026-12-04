import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { sanitizePostHtml } from '../../sanitize-post-html';
import {
	replaceEmEnDashesInHtml,
	replaceEmEnDashesInPlainText
} from '../../shared/seo/content-transform';
import { enforcePublishSeoGate } from '../../shared/seo/score';
import {
	computeReadingTime,
	countContentWords,
	extractTocFromHtml,
	normalizePostHeadings
} from '../../shared/seo/toc';
import { writeAuditLog } from '../audit';
import { ensureDbReady } from '../db';
import { postCategories, posts, postTags, redirects, revisions } from '../db/schema';
import { invalidatePublicBlogCache, notifySearchEnginesAsync } from '../posts/cache';
import { stripPasswordFromPostRow } from '../posts/visibility';

export async function restorePostRevision(
	postId: number,
	revisionId: number,
	actorUserId?: string | null
) {
	const db = await ensureDbReady();

	return db.transaction(async (tx) => {
		const postRows = await tx
			.select()
			.from(posts)
			.where(and(eq(posts.id, postId), isNull(posts.deletedAt)))
			.for('update');

		const currentPost = postRows[0];
		if (!currentPost) {
			throw new Error('POST_NOT_FOUND: Post does not exist or is in Trash.');
		}

		const revRows = await tx
			.select()
			.from(revisions)
			.where(and(eq(revisions.id, revisionId), eq(revisions.postId, postId)))
			.limit(1);

		const rev = revRows[0];
		if (!rev) {
			throw new Error('REVISION_NOT_FOUND: Revision does not belong to this post.');
		}

		// Strip dashes and sanitize restored snapshot (Section 7.4 & 7.7)
		const restoredTitle = replaceEmEnDashesInPlainText(rev.titleSnapshot);
		const restoredExcerpt =
			rev.excerptSnapshot !== null ? replaceEmEnDashesInPlainText(rev.excerptSnapshot) : null;
		const restoredContent = sanitizePostHtml(replaceEmEnDashesInHtml(rev.contentSnapshot));

		const newWordCount = countContentWords(restoredContent);
		const newReadingTime = computeReadingTime(newWordCount);
		const newToc = extractTocFromHtml(restoredContent, restoredTitle);

		// Re-gate ONLY if currently scheduled (Section 7.6 & 7.7)
		if (currentPost.status === 'scheduled') {
			const [catRows, tagRows] = await Promise.all([
				tx
					.select({ categoryId: postCategories.categoryId })
					.from(postCategories)
					.where(eq(postCategories.postId, postId)),
				tx.select({ tagId: postTags.tagId }).from(postTags).where(eq(postTags.postId, postId))
			]);

			enforcePublishSeoGate({
				title: restoredTitle,
				slug: currentPost.slug,
				content: restoredContent,
				excerpt: restoredExcerpt,
				metaTitle: currentPost.metaTitle,
				metaDescription: currentPost.metaDescription,
				coverImage: currentPost.coverImage,
				coverImageAlt: currentPost.coverImageAlt,
				coverImageCaption: currentPost.coverImageCaption,
				ogTitle: currentPost.ogTitle,
				ogDescription: currentPost.ogDescription,
				ogImage: currentPost.ogImage,
				twitterTitle: currentPost.twitterTitle,
				twitterDescription: currentPost.twitterDescription,
				authorId: currentPost.authorId,
				categoryId: currentPost.categoryId,
				categoryIds: catRows.map((c) => c.categoryId),
				tagIds: tagRows.map((t) => t.tagId),
				focusKeyword: currentPost.focusKeyword,
				secondaryKeywords: currentPost.secondaryKeywords,
				faqItems: currentPost.faqItems,
				publishedAt: currentPost.publishedAt,
				updatedAt: currentPost.updatedAt
			});
		}

		const now = new Date();
		const wordCountDelta = newWordCount - (currentPost.wordCount ?? 0);

		const updatedRows = await tx
			.update(posts)
			.set({
				title: restoredTitle,
				content: restoredContent,
				excerpt: restoredExcerpt,
				wordCount: newWordCount,
				readingTime: newReadingTime,
				tableOfContents: JSON.stringify(newToc),
				contentUpdatedAt: now,
				updatedAt: now
			})
			.where(eq(posts.id, postId))
			.returning();

		await tx.insert(revisions).values({
			postId,
			userId: actorUserId ?? null,
			titleSnapshot: restoredTitle,
			contentSnapshot: restoredContent,
			excerptSnapshot: restoredExcerpt,
			wordCount: newWordCount,
			wordCountDelta,
			changeType: 'restore',
			createdAt: now
		});

		await writeAuditLog(
			{
				actorUserId,
				action: 'post.restore_revision',
				entityType: 'post',
				entityId: postId,
				summary: { revisionId }
			},
			tx
		);

		return stripPasswordFromPostRow(updatedRows[0]);
	});
}

export async function trashPost(
	postId: number,
	actorUserId?: string | null,
	waitUntil?: (p: Promise<unknown>) => void
) {
	const db = await ensureDbReady();
	const now = new Date();

	const result = await db.transaction(async (tx) => {
		const rows = await tx
			.select()
			.from(posts)
			.where(and(eq(posts.id, postId), isNull(posts.deletedAt)))
			.limit(1);

		const existing = rows[0];
		if (!existing) {
			throw new Error('POST_NOT_FOUND: Post not found or already in Trash.');
		}

		const updated = await tx
			.update(posts)
			.set({
				deletedAt: now,
				featured: false,
				updatedAt: now
			})
			.where(eq(posts.id, postId))
			.returning();

		// Deactivate redirects pointing at the trashed post's path (Section 7.11)
		const targetPath = `/blog/${existing.slug}`;
		await tx
			.update(redirects)
			.set({ isActive: false })
			.where(and(eq(redirects.targetPath, targetPath), eq(redirects.isActive, true)));

		await writeAuditLog(
			{
				actorUserId,
				action: 'post.trash',
				entityType: 'post',
				entityId: postId,
				summary: { slug: existing.slug }
			},
			tx
		);

		return updated[0];
	});

	if (result.published) {
		invalidatePublicBlogCache(['/blog', `/blog/${result.slug}`, '/rss.xml', '/sitemap.xml']);
		notifySearchEnginesAsync([`https://growyourfaithministries.org/blog/${result.slug}`], {
			waitUntil
		});
	}

	return stripPasswordFromPostRow(result);
}

export async function restoreTrashedPost(
	postId: number,
	actorUserId?: string | null,
	waitUntil?: (p: Promise<unknown>) => void
) {
	const db = await ensureDbReady();
	const now = new Date();

	const result = await db.transaction(async (tx) => {
		const rows = await tx
			.select()
			.from(posts)
			.where(and(eq(posts.id, postId), isNotNull(posts.deletedAt)))
			.limit(1);

		const existing = rows[0];
		if (!existing) {
			throw new Error('POST_NOT_FOUND: Post is not in Trash.');
		}

		// Strip dashes on restore and recompute derived metrics (Section 7.4)
		const cleanTitle = replaceEmEnDashesInPlainText(existing.title);
		const cleanContent = sanitizePostHtml(replaceEmEnDashesInHtml(existing.content));
		const cleanExcerpt =
			existing.excerpt !== null ? replaceEmEnDashesInPlainText(existing.excerpt) : null;
		const { toc } = normalizePostHeadings(cleanContent, cleanTitle);
		const wordCount = countContentWords(cleanContent);
		const readingTime = Math.max(1, Math.ceil(wordCount / 200));

		// Restored posts always return as 'draft' so an operator explicitly clicks Publish again
		const updated = await tx
			.update(posts)
			.set({
				title: cleanTitle,
				content: cleanContent,
				excerpt: cleanExcerpt,
				status: 'draft',
				published: false,
				wordCount,
				readingTime,
				tableOfContents: JSON.stringify(toc),
				deletedAt: null,
				updatedAt: now
			})
			.where(eq(posts.id, postId))
			.returning();

		await writeAuditLog(
			{
				actorUserId,
				action: 'post.restore_from_trash',
				entityType: 'post',
				entityId: postId,
				summary: { slug: existing.slug }
			},
			tx
		);

		return updated[0];
	});

	if (result.published) {
		invalidatePublicBlogCache(['/blog', `/blog/${result.slug}`, '/rss.xml', '/sitemap.xml']);
		notifySearchEnginesAsync([`https://growyourfaithministries.org/blog/${result.slug}`], {
			waitUntil
		});
	}

	return stripPasswordFromPostRow(result);
}

export async function permanentlyDeletePost(postId: number, actorUserId?: string | null) {
	const db = await ensureDbReady();

	return db.transaction(async (tx) => {
		const rows = await tx.select().from(posts).where(eq(posts.id, postId)).limit(1);
		const existing = rows[0];
		if (!existing) {
			throw new Error('POST_NOT_FOUND: Post does not exist.');
		}

		const targetPath = `/blog/${existing.slug}`;
		await tx
			.update(redirects)
			.set({ isActive: false })
			.where(and(eq(redirects.targetPath, targetPath), eq(redirects.isActive, true)));

		await tx.delete(posts).where(eq(posts.id, postId));

		await writeAuditLog(
			{
				actorUserId,
				action: 'post.delete_permanently',
				entityType: 'post',
				entityId: postId,
				summary: { slug: existing.slug }
			},
			tx
		);

		return { deleted: true, id: postId, slug: existing.slug };
	});
}

export async function emptyTrash(actorUserId?: string | null) {
	const db = await ensureDbReady();
	return db.transaction(async (tx) => {
		const trashedRows = await tx
			.select({ id: posts.id, slug: posts.slug })
			.from(posts)
			.where(isNotNull(posts.deletedAt));

		if (trashedRows.length === 0) {
			return { deletedCount: 0 };
		}

		const targetPaths = trashedRows.map((r) => `/blog/${r.slug}`);
		await tx
			.update(redirects)
			.set({ isActive: false })
			.where(and(inArray(redirects.targetPath, targetPaths), eq(redirects.isActive, true)));

		const ids = trashedRows.map((r) => r.id);
		await tx.delete(posts).where(inArray(posts.id, ids));

		await writeAuditLog(
			{
				actorUserId,
				action: 'post.empty_trash',
				entityType: 'post',
				entityId: 'trash',
				summary: { deletedCount: trashedRows.length, ids }
			},
			tx
		);

		return { deletedCount: trashedRows.length };
	});
}
