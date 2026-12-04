import {
	and,
	asc,
	count,
	desc,
	eq,
	gt,
	ilike,
	inArray,
	isNotNull,
	isNull,
	lt,
	ne,
	notIlike,
	or
} from 'drizzle-orm';
import { sanitizePostHtml } from '../../sanitize-post-html';
import { computeReadingTime, countContentWords, normalizePostHeadings } from '../../shared/seo/toc';
import { ensureDbReady } from '../db';
import {
	authors,
	categories,
	postCategories,
	posts,
	postTags,
	relatedPosts,
	revisions,
	tags
} from '../db/schema';
import {
	buildLockedPostPayload,
	isPostLiveAtReadTime,
	isPubliclyIndexablePost,
	publicIndexablePostPredicate,
	stripPasswordFromPostRow
} from '../posts/visibility';

export const INTERNAL_LINK_PRIORITY_SLUGS = new Set([
	'ultimate-guide-to-options-greeks',
	'how-we-shorted-oxy-put-options-600-percent-overnight',
	'growing-a-500-dollar-small-options-account-without-blowing-up'
]);

export async function checkSlugAvailable(slug: string, excludePostId?: number): Promise<boolean> {
	const clean = slug.trim().toLowerCase();
	if (!clean) return false;
	const db = await ensureDbReady();
	const rows = await db
		.select({ id: posts.id })
		.from(posts)
		.where(
			excludePostId
				? and(eq(posts.slug, clean), ne(posts.id, excludePostId))
				: eq(posts.slug, clean)
		)
		.limit(1);
	return rows.length === 0;
}

export async function getPostById(id: number) {
	const db = await ensureDbReady();
	// MUST filter `deleted_at IS NULL` so trashed posts cannot be loaded into the editor (Section 5.4)
	const rows = await db
		.select()
		.from(posts)
		.where(and(eq(posts.id, id), isNull(posts.deletedAt)))
		.limit(1);

	const post = rows[0];
	if (!post) return null;

	const [catRows, tagRows, relRows] = await Promise.all([
		db
			.select({ categoryId: postCategories.categoryId })
			.from(postCategories)
			.where(eq(postCategories.postId, id)),
		db.select({ tagId: postTags.tagId }).from(postTags).where(eq(postTags.postId, id)),
		db
			.select({ relatedPostId: relatedPosts.relatedPostId })
			.from(relatedPosts)
			.where(eq(relatedPosts.postId, id))
			.orderBy(asc(relatedPosts.sortOrder))
	]);

	return {
		...stripPasswordFromPostRow(post),
		categoryIds: catRows.map((c) => c.categoryId),
		tagIds: tagRows.map((t) => t.tagId),
		relatedPostIds: relRows.map((r) => r.relatedPostId)
	};
}

export async function listAdminPosts() {
	const db = await ensureDbReady();
	const rows = await db
		.select({
			post: posts,
			authorName: authors.name,
			categoryName: categories.name
		})
		.from(posts)
		.leftJoin(authors, eq(posts.authorId, authors.id))
		.leftJoin(categories, eq(posts.categoryId, categories.id))
		.where(isNull(posts.deletedAt))
		.orderBy(desc(posts.updatedAt), desc(posts.id));

	return rows.map(({ post, authorName, categoryName }) => ({
		...stripPasswordFromPostRow(post),
		authorName: authorName ?? null,
		categoryName: categoryName ?? null
	}));
}

export async function listTrashedPosts() {
	const db = await ensureDbReady();
	const rows = await db
		.select({
			post: posts,
			authorName: authors.name,
			categoryName: categories.name
		})
		.from(posts)
		.leftJoin(authors, eq(posts.authorId, authors.id))
		.leftJoin(categories, eq(posts.categoryId, categories.id))
		.where(isNotNull(posts.deletedAt))
		.orderBy(desc(posts.deletedAt), desc(posts.id));

	return rows.map(({ post, authorName, categoryName }) => ({
		...stripPasswordFromPostRow(post),
		authorName: authorName ?? null,
		categoryName: categoryName ?? null
	}));
}

export async function listPostRevisions(postId: number) {
	const db = await ensureDbReady();
	// Latest 50 WITHOUT full content_snapshot (Section 7.7)
	return db
		.select({
			id: revisions.id,
			postId: revisions.postId,
			userId: revisions.userId,
			titleSnapshot: revisions.titleSnapshot,
			excerptSnapshot: revisions.excerptSnapshot,
			wordCount: revisions.wordCount,
			wordCountDelta: revisions.wordCountDelta,
			changeType: revisions.changeType,
			createdAt: revisions.createdAt
		})
		.from(revisions)
		.where(eq(revisions.postId, postId))
		.orderBy(desc(revisions.createdAt), desc(revisions.id))
		.limit(50);
}

export async function getPostRevisionById(postId: number, revisionId: number) {
	const db = await ensureDbReady();
	const rows = await db
		.select()
		.from(revisions)
		.where(and(eq(revisions.id, revisionId), eq(revisions.postId, postId)))
		.limit(1);

	return rows[0] ?? null;
}

export async function listFeaturedPosts(limit: number = 3) {
	const db = await ensureDbReady();
	const now = new Date();
	const rows = await db
		.select({
			post: posts,
			authorName: authors.name,
			authorSlug: authors.slug,
			authorAvatar: authors.avatar,
			categoryName: categories.name,
			categorySlug: categories.slug
		})
		.from(posts)
		.leftJoin(authors, eq(posts.authorId, authors.id))
		.leftJoin(categories, eq(posts.categoryId, categories.id))
		.where(and(publicIndexablePostPredicate(now), eq(posts.featured, true)))
		.orderBy(desc(posts.publishedAt), desc(posts.id))
		.limit(limit);

	return rows.map((r) => ({
		...stripPasswordFromPostRow(r.post),
		authorName: r.authorName,
		authorSlug: r.authorSlug,
		authorAvatar: r.authorAvatar,
		categoryName: r.categoryName,
		categorySlug: r.categorySlug
	}));
}

export async function listPublicPosts(options?: {
	page?: number;
	perPage?: number;
	categoryId?: number;
	tagId?: number;
	search?: string;
}) {
	const db = await ensureDbReady();
	const now = new Date();
	const page = Math.max(1, options?.page ?? 1);
	const perPage = Math.max(1, Math.min(50, options?.perPage ?? 12));
	const offset = (page - 1) * perPage;

	const filters = [publicIndexablePostPredicate(now)];

	if (options?.categoryId) {
		const catId = options.categoryId;
		const pivotPostIds = db
			.select({ postId: postCategories.postId })
			.from(postCategories)
			.where(eq(postCategories.categoryId, catId));
		filters.push(or(eq(posts.categoryId, catId), inArray(posts.id, pivotPostIds))!);
	}

	if (options?.tagId) {
		const pivotPostIds = db
			.select({ postId: postTags.postId })
			.from(postTags)
			.where(eq(postTags.tagId, options.tagId));
		filters.push(inArray(posts.id, pivotPostIds));
	}

	if (options?.search && options.search.trim()) {
		const escaped = options.search.trim().replace(/[%_\\]/g, '\\$&');
		const pattern = `%${escaped}%`;
		filters.push(or(ilike(posts.title, pattern), ilike(posts.excerpt, pattern))!);
		filters.push(
			or(
				isNull(posts.customFields),
				notIlike(posts.customFields, '%"__excludeFromSearch","value":"true"%')
			)!
		);
	}

	const whereClause = and(...filters)!;

	const [totalRows, items] = await Promise.all([
		db.select({ total: count() }).from(posts).where(whereClause),
		db
			.select({
				post: posts,
				authorName: authors.name,
				authorSlug: authors.slug,
				authorAvatar: authors.avatar,
				authorJobTitle: authors.jobTitle,
				categoryName: categories.name,
				categorySlug: categories.slug,
				categoryColor: categories.color
			})
			.from(posts)
			.leftJoin(authors, eq(posts.authorId, authors.id))
			.leftJoin(categories, eq(posts.categoryId, categories.id))
			.where(whereClause)
			.orderBy(desc(posts.isSticky), desc(posts.publishedAt), desc(posts.id))
			.limit(perPage)
			.offset(offset)
	]);

	const total = Number(totalRows[0]?.total ?? 0);

	return {
		items: items.map((r) => ({
			...stripPasswordFromPostRow(r.post),
			authorName: r.authorName,
			authorSlug: r.authorSlug,
			authorAvatar: r.authorAvatar,
			authorJobTitle: r.authorJobTitle,
			categoryName: r.categoryName,
			categorySlug: r.categorySlug,
			categoryColor: r.categoryColor
		})),
		total,
		page,
		perPage,
		totalPages: Math.max(1, Math.ceil(total / perPage))
	};
}

export async function listSitemapBlogEntries() {
	const db = await ensureDbReady();
	const now = new Date();
	return db
		.select({
			slug: posts.slug,
			coverImage: posts.coverImage,
			publishedAt: posts.publishedAt,
			updatedAt: posts.updatedAt,
			contentUpdatedAt: posts.contentUpdatedAt
		})
		.from(posts)
		.where(publicIndexablePostPredicate(now))
		.orderBy(desc(posts.publishedAt), desc(posts.id));
}

export interface RelatedCandidate {
	id: number;
	slug: string;
	title: string;
	excerpt?: string | null;
	coverImage?: string | null;
	coverImageAlt?: string | null;
	readingTime?: number;
	categoryId: number | null;
	categoryName?: string | null;
	categorySlug?: string | null;
	tagIds: number[];
	publishedAt: Date | string | null;
}

/**
 * Pure related-post ranking function (Section 10.4):
 * Score = shared tags * 2 + 3 (if same primary category) + 4 (if slug in prioritySlugs).
 * Ties broken by newest `publishedAt`, then lower `id`. Top 3.
 */
export function rankRelatedPosts<T extends RelatedCandidate>(
	current: {
		id: number;
		categoryId: number | null;
		tagIds: number[];
	},
	candidates: T[],
	prioritySlugs: ReadonlySet<string> = INTERNAL_LINK_PRIORITY_SLUGS
): T[] {
	const currentTagSet = new Set(current.tagIds);

	const scored = candidates
		.filter((c) => c.id !== current.id)
		.map((candidate) => {
			let sharedTags = 0;
			for (const tid of candidate.tagIds) {
				if (currentTagSet.has(tid)) sharedTags += 1;
			}
			const sameCategoryBonus =
				current.categoryId !== null && candidate.categoryId === current.categoryId ? 3 : 0;
			const priorityBonus = prioritySlugs.has(candidate.slug) ? 4 : 0;
			const score = sharedTags * 2 + sameCategoryBonus + priorityBonus;
			const pubMs = candidate.publishedAt
				? candidate.publishedAt instanceof Date
					? candidate.publishedAt.getTime()
					: Date.parse(candidate.publishedAt)
				: 0;

			return {
				candidate,
				score,
				pubMs: Number.isNaN(pubMs) ? 0 : pubMs
			};
		});

	scored.sort((a, b) => {
		if (b.score !== a.score) return b.score - a.score;
		if (b.pubMs !== a.pubMs) return b.pubMs - a.pubMs;
		return a.candidate.id - b.candidate.id;
	});

	return scored.slice(0, 3).map((s) => s.candidate);
}

export function stripDuplicateLeadImage(
	html: string,
	coverImageUrl: string | null | undefined
): string {
	if (!html || !coverImageUrl) return html;
	const getFileStem = (url: string) => {
		const filename = url.split('/').pop()?.split('?')[0] ?? '';
		return filename
			.replace(/-(?:480|800|1200)w\.(?:webp|png|jpe?g|avif)$/i, '')
			.replace(/\.[a-z0-9]+$/i, '')
			.toLowerCase();
	};
	const coverStem = getFileStem(coverImageUrl);
	if (!coverStem) return html;

	return html.replace(
		/^\s*(?:<p>\s*)?<img\b[^>]*?\bsrc=["']([^"']+)["'][^>]*>\s*(?:<\/p>)?/i,
		(full, imgSrc: string) => {
			if (getFileStem(imgSrc) === coverStem) {
				return '';
			}
			return full;
		}
	);
}

export async function getPublicPostViewBySlug(
	slug: string,
	options?: {
		isAdmin?: boolean;
		hasValidPreviewToken?: boolean;
		isPasswordUnlocked?: (postId: number, storedPasswordHash: string | null) => boolean;
	}
) {
	const db = await ensureDbReady();
	const now = new Date();
	const cleanSlug = slug.trim().toLowerCase();

	const rows = await db
		.select({
			post: posts,
			author: authors,
			category: categories
		})
		.from(posts)
		.leftJoin(authors, eq(posts.authorId, authors.id))
		.leftJoin(categories, eq(posts.categoryId, categories.id))
		.where(and(eq(posts.slug, cleanSlug), isNull(posts.deletedAt)))
		.limit(1);

	const row = rows[0];
	if (!row) {
		return { status: 404 as const };
	}

	const { post, author, category } = row;
	const canBypassLiveCheck = Boolean(options?.isAdmin || options?.hasValidPreviewToken);

	if (!canBypassLiveCheck && !isPostLiveAtReadTime(post, now)) {
		return { status: 404 as const };
	}

	// Members visibility -> 403 for non-admins (Section 7.15)
	if (post.visibility === 'members' && !options?.isAdmin) {
		return { status: 403 as const, title: post.title, slug: post.slug };
	}

	// Password-protected branch (Section 7.15)
	if (post.visibility === 'password_protected' && !options?.isAdmin) {
		const unlocked = options?.isPasswordUnlocked
			? options.isPasswordUnlocked(post.id, post.password)
			: false;

		if (!unlocked) {
			return {
				status: 200 as const,
				locked: true as const,
				payload: buildLockedPostPayload(post)
			};
		}
	}

	// Fetch tags, manual related posts (ordered by sort_order, capped at 3), and prev/next posts
	const [postTagRows, manualRelRows, prevRows, nextRows] = await Promise.all([
		db
			.select({
				id: tags.id,
				name: tags.name,
				slug: tags.slug
			})
			.from(postTags)
			.innerJoin(tags, eq(postTags.tagId, tags.id))
			.where(eq(postTags.postId, post.id)),
		db
			.select({
				post: posts,
				categoryName: categories.name,
				categorySlug: categories.slug,
				sortOrder: relatedPosts.sortOrder
			})
			.from(relatedPosts)
			.innerJoin(posts, eq(relatedPosts.relatedPostId, posts.id))
			.leftJoin(categories, eq(posts.categoryId, categories.id))
			.where(and(eq(relatedPosts.postId, post.id), publicIndexablePostPredicate(now)))
			.orderBy(asc(relatedPosts.sortOrder))
			.limit(3),
		post.publishedAt
			? db
					.select({ title: posts.title, slug: posts.slug })
					.from(posts)
					.where(
						and(
							publicIndexablePostPredicate(now),
							ne(posts.id, post.id),
							lt(posts.publishedAt, post.publishedAt)
						)
					)
					.orderBy(desc(posts.publishedAt), desc(posts.id))
					.limit(1)
			: Promise.resolve([]),
		post.publishedAt
			? db
					.select({ title: posts.title, slug: posts.slug })
					.from(posts)
					.where(
						and(
							publicIndexablePostPredicate(now),
							ne(posts.id, post.id),
							gt(posts.publishedAt, post.publishedAt)
						)
					)
					.orderBy(asc(posts.publishedAt), asc(posts.id))
					.limit(1)
			: Promise.resolve([])
	]);

	let finalRelated = manualRelRows.map((r) => ({
		id: r.post.id,
		slug: r.post.slug,
		title: r.post.title,
		excerpt: r.post.excerpt,
		coverImage: r.post.coverImage,
		coverImageAlt: r.post.coverImageAlt,
		readingTime: r.post.readingTime,
		categoryId: r.post.categoryId,
		categoryName: r.categoryName,
		categorySlug: r.categorySlug,
		publishedAt: r.post.publishedAt
	}));

	if (finalRelated.length === 0) {
		const candidateRows = await db
			.select({
				post: posts,
				categoryName: categories.name,
				categorySlug: categories.slug
			})
			.from(posts)
			.leftJoin(categories, eq(posts.categoryId, categories.id))
			.where(and(publicIndexablePostPredicate(now), ne(posts.id, post.id)))
			.orderBy(desc(posts.publishedAt), desc(posts.id))
			.limit(40);

		const candidateIds = candidateRows.map((c) => c.post.id);
		const candidateTagRows =
			candidateIds.length > 0
				? await db
						.select({ postId: postTags.postId, tagId: postTags.tagId })
						.from(postTags)
						.where(inArray(postTags.postId, candidateIds))
				: [];

		const tagsByPost = new Map<number, number[]>();
		for (const tr of candidateTagRows) {
			const arr = tagsByPost.get(tr.postId) ?? [];
			arr.push(tr.tagId);
			tagsByPost.set(tr.postId, arr);
		}

		const ranked = rankRelatedPosts(
			{
				id: post.id,
				categoryId: post.categoryId,
				tagIds: postTagRows.map((t) => t.id)
			},
			candidateRows.map((c) => ({
				id: c.post.id,
				slug: c.post.slug,
				title: c.post.title,
				excerpt: c.post.excerpt,
				coverImage: c.post.coverImage,
				coverImageAlt: c.post.coverImageAlt,
				readingTime: c.post.readingTime,
				categoryId: c.post.categoryId,
				categoryName: c.categoryName,
				categorySlug: c.categorySlug,
				tagIds: tagsByPost.get(c.post.id) ?? [],
				publishedAt: c.post.publishedAt
			}))
		);

		finalRelated = ranked;
	}

	let effectiveTitle = post.title;
	let effectiveExcerpt = post.excerpt;
	let effectiveContent = post.content;
	let effectiveWordCount = post.wordCount;
	let effectiveReadingTime = post.readingTime;

	if (options?.hasValidPreviewToken) {
		const [latestRev] = await db
			.select()
			.from(revisions)
			.where(eq(revisions.postId, post.id))
			.orderBy(desc(revisions.createdAt), desc(revisions.id))
			.limit(1);

		if (
			latestRev &&
			latestRev.changeType === 'autosave' &&
			latestRev.createdAt.getTime() >= post.updatedAt.getTime()
		) {
			effectiveTitle = latestRev.titleSnapshot || post.title;
			effectiveExcerpt = latestRev.excerptSnapshot ?? post.excerpt;
			effectiveContent = latestRev.contentSnapshot;
			effectiveWordCount =
				latestRev.wordCount > 0 ? latestRev.wordCount : countContentWords(effectiveContent);
			effectiveReadingTime = computeReadingTime(effectiveWordCount);
		}
	}

	const sanitizedBody = stripDuplicateLeadImage(
		sanitizePostHtml(effectiveContent),
		post.coverImage
	);
	const { html: normalizedHtml, toc } = normalizePostHeadings(sanitizedBody, effectiveTitle);

	return {
		status: 200 as const,
		locked: false as const,
		post: {
			...stripPasswordFromPostRow(post),
			title: effectiveTitle,
			excerpt: effectiveExcerpt,
			content: normalizedHtml,
			wordCount: effectiveWordCount,
			readingTime: effectiveReadingTime,
			toc,
			author: author ?? null,
			category: category ?? null,
			tags: postTagRows,
			relatedPosts: finalRelated,
			previousPost: prevRows[0] ?? null,
			nextPost: nextRows[0] ?? null,
			isIndexable: isPubliclyIndexablePost(post, now)
		}
	};
}
