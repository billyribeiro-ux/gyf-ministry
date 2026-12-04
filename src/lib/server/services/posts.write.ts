import { and, desc, eq, isNull } from 'drizzle-orm';
import { sanitizePostHtml } from '../../sanitize-post-html';
import {
	postAutosaveSchema,
	postCreateSchema,
	postPatchSchema,
	postQuickUpdateSchema,
	postUpdateSchema,
	type PostAutosaveInput,
	type PostCreateInput,
	type PostPatchInput,
	type PostQuickUpdateInput,
	type PostUpdateInput
} from '../../shared/schemas/posts';
import { applyPostAutofill } from '../../shared/seo/autofill';
import {
	applyContentSeoTransforms,
	replaceEmEnDashesInHtml,
	replaceEmEnDashesInPlainText
} from '../../shared/seo/content-transform';
import { enforcePublishSeoGate } from '../../shared/seo/score';
import { computeReadingTime, countContentWords, extractTocFromHtml } from '../../shared/seo/toc';
import { writeAuditLog } from '../audit';
import { ensureDbReady } from '../db';
import {
	AUTOSAVE_RETENTION_LIMIT,
	pruneAutosaveRevisions,
	savePostWithRedirect
} from '../db/save-post';
import { posts, revisions } from '../db/schema';
import { invalidatePublicBlogCache, notifySearchEnginesAsync } from '../posts/cache';
import { hashPostPassword, stripPasswordFromPostRow } from '../posts/visibility';
import { lookupActiveMediaByUrls, resolveCoverDimensions } from './posts.media.ts';
import { getPostById } from './posts.reads.ts';

export async function createPost(
	rawInput: PostCreateInput,
	actorUserId?: string | null,
	waitUntil?: (p: Promise<unknown>) => void
) {
	const parsed = postCreateSchema.parse(rawInput);

	// 1. Run content & SEO transforms BEFORE sanitise, autofill, and gate (Section 7.4)
	const transformRes = await applyContentSeoTransforms(parsed, lookupActiveMediaByUrls);
	const transformed = transformRes.data;

	// 2. Run HTML sanitiser
	const sanitizedContent = sanitizePostHtml(transformed.content);
	if (!sanitizedContent.trim()) {
		throw new Error('VALIDATION_ERROR: Post content cannot be empty after sanitization.');
	}

	// 3. Run autofill on blank fields only
	const autofilled = applyPostAutofill({
		...transformed,
		content: sanitizedContent
	});

	// 4. Compute metrics
	const wordCount = countContentWords(autofilled.content);
	const readingTime = computeReadingTime(wordCount);
	const toc = extractTocFromHtml(autofilled.content, autofilled.title);

	// 5. Determine primary category & dedupe taxonomy IDs
	const dedupedCategoryIds = [...new Set((autofilled.categoryIds ?? []).filter((id) => id > 0))];
	let primaryCategoryId = autofilled.categoryId ?? null;
	if (primaryCategoryId && !dedupedCategoryIds.includes(primaryCategoryId)) {
		dedupedCategoryIds.unshift(primaryCategoryId);
	} else if (!primaryCategoryId && dedupedCategoryIds.length > 0) {
		primaryCategoryId = dedupedCategoryIds[0];
	}
	const dedupedTagIds = [...new Set((autofilled.tagIds ?? []).filter((id) => id > 0))];
	const dedupedRelatedIds = [...new Set((autofilled.relatedPostIds ?? []).filter((id) => id > 0))];

	// 6. Enforce publish SEO gate on FINAL values when status is published or scheduled (Section 7.6)
	const targetStatus = autofilled.status ?? 'draft';
	if (targetStatus === 'published' || targetStatus === 'scheduled') {
		enforcePublishSeoGate({
			...autofilled,
			categoryId: primaryCategoryId,
			categoryIds: dedupedCategoryIds,
			tagIds: dedupedTagIds
		});
	}

	// 7. Password handling (hash when password_protected, clear otherwise)
	const passwordToStore =
		autofilled.visibility === 'password_protected' && autofilled.password
			? hashPostPassword(autofilled.password)
			: null;

	const coverDims = await resolveCoverDimensions(autofilled.coverImage);

	// 8. Atomic transaction save
	const saveResult = await savePostWithRedirect({
		mode: 'create',
		actorUserId,
		values: {
			title: autofilled.title,
			slug: autofilled.slug,
			excerpt: autofilled.excerpt ?? null,
			content: autofilled.content,
			authorId: autofilled.authorId ?? null,
			coAuthorIds: autofilled.coAuthorIds ?? null,
			categoryId: primaryCategoryId,
			coverImage: autofilled.coverImage || null,
			coverImageAlt: autofilled.coverImageAlt ?? null,
			coverImageCaption: autofilled.coverImageCaption ?? null,
			coverImageWidth: coverDims.width,
			coverImageHeight: coverDims.height,
			metaTitle: autofilled.metaTitle ?? null,
			metaDescription: autofilled.metaDescription ?? null,
			ogTitle: autofilled.ogTitle ?? null,
			ogDescription: autofilled.ogDescription ?? null,
			ogImage: autofilled.ogImage || null,
			canonicalUrl: autofilled.canonicalUrl || null,
			focusKeyword: autofilled.focusKeyword ?? null,
			secondaryKeywords: autofilled.secondaryKeywords ?? null,
			robotsNoindex: autofilled.robotsNoindex ?? false,
			robotsNofollow: autofilled.robotsNofollow ?? false,
			schemaType: autofilled.schemaType ?? 'BlogPosting',
			twitterCardType: autofilled.twitterCardType ?? 'summary_large_image',
			twitterTitle: autofilled.twitterTitle ?? null,
			twitterDescription: autofilled.twitterDescription ?? null,
			twitterImage: autofilled.twitterImage || null,
			readingTime,
			wordCount,
			tableOfContents: JSON.stringify(toc),
			faqItems: autofilled.faqItems ?? null,
			status: targetStatus,
			visibility: autofilled.visibility ?? 'public',
			password: passwordToStore,
			template: autofilled.template ?? 'default',
			postFormat: autofilled.postFormat ?? 'standard',
			customFields: autofilled.customFields ?? null,
			featured: autofilled.featured ?? false,
			isPillar: autofilled.isPillar ?? false,
			isSticky: autofilled.isSticky ?? false,
			commentsEnabled: autofilled.commentsEnabled ?? true,
			pingbacksEnabled: autofilled.pingbacksEnabled ?? false,
			language: autofilled.language ?? 'en',
			translationOfId: autofilled.translationOfId ?? null,
			seriesId: autofilled.seriesId ?? null,
			seriesOrder: autofilled.seriesOrder ?? null,
			isFixture: autofilled.isFixture ?? false,
			scheduledAt: autofilled.scheduledAt ? new Date(autofilled.scheduledAt) : null,
			expiresAt: autofilled.expiresAt ? new Date(autofilled.expiresAt) : null
		},
		categoryIds: dedupedCategoryIds,
		tagIds: dedupedTagIds,
		relatedPostIds: dedupedRelatedIds,
		writeRevision: true,
		revisionChangeType: 'manual'
	});

	if (transformRes.changes.length > 0) {
		await writeAuditLog({
			actorUserId,
			action: 'post.content_transforms',
			entityType: 'post',
			entityId: saveResult.post.id,
			summary: { changes: transformRes.changes }
		});
	}

	await writeAuditLog({
		actorUserId,
		action: 'post.create',
		entityType: 'post',
		entityId: saveResult.post.id,
		summary: {
			slug: saveResult.post.slug,
			status: saveResult.post.status
		}
	});

	if (saveResult.post.status === 'published') {
		invalidatePublicBlogCache([
			'/blog',
			`/blog/${saveResult.post.slug}`,
			'/rss.xml',
			'/sitemap.xml'
		]);
		notifySearchEnginesAsync([`https://growyourfaithministries.org/blog/${saveResult.post.slug}`], {
			waitUntil
		});
	}

	return {
		...stripPasswordFromPostRow(saveResult.post),
		categoryIds: saveResult.categoryIds,
		tagIds: saveResult.tagIds,
		relatedPostIds: saveResult.relatedPostIds,
		renamedFromSlug: saveResult.renamedFromSlug,
		rewrittenInternalLinksCount: saveResult.rewrittenInternalLinksCount
	};
}

export async function updatePost(
	rawInput: PostUpdateInput,
	actorUserId?: string | null,
	waitUntil?: (p: Promise<unknown>) => void
) {
	const parsed = postUpdateSchema.parse(rawInput);
	const db = await ensureDbReady();

	const existingRows = await db
		.select()
		.from(posts)
		.where(and(eq(posts.id, parsed.id), isNull(posts.deletedAt)))
		.limit(1);

	const existingPost = existingRows[0];
	if (!existingPost) {
		throw new Error('POST_NOT_FOUND: Post does not exist or is in Trash.');
	}

	// 1. Content & SEO transforms
	const transformRes = await applyContentSeoTransforms(parsed, lookupActiveMediaByUrls);
	const transformed = transformRes.data;

	// 2. Sanitise body
	const sanitizedContent = sanitizePostHtml(transformed.content);
	if (!sanitizedContent.trim()) {
		throw new Error('VALIDATION_ERROR: Post content cannot be empty after sanitization.');
	}

	// 3. Autofill blank fields
	const autofilled = applyPostAutofill({
		...transformed,
		content: sanitizedContent
	});

	// 4. Metrics
	const wordCount = countContentWords(autofilled.content);
	const readingTime = computeReadingTime(wordCount);
	const toc = extractTocFromHtml(autofilled.content, autofilled.title);

	const dedupedCategoryIds = [...new Set((autofilled.categoryIds ?? []).filter((id) => id > 0))];
	let primaryCategoryId = autofilled.categoryId ?? null;
	if (primaryCategoryId && !dedupedCategoryIds.includes(primaryCategoryId)) {
		dedupedCategoryIds.unshift(primaryCategoryId);
	} else if (!primaryCategoryId && dedupedCategoryIds.length > 0) {
		primaryCategoryId = dedupedCategoryIds[0];
	}
	const dedupedTagIds = [...new Set((autofilled.tagIds ?? []).filter((id) => id > 0))];
	const dedupedRelatedIds = [
		...new Set((autofilled.relatedPostIds ?? []).filter((id) => id > 0 && id !== parsed.id))
	];

	// 5. Gate placement (Section 7.6):
	// Runs on update when transitioning to published, or any save with status scheduled.
	// Already-live posts (existingPost.status === 'published' && targetStatus === 'published') are NOT re-gated.
	const targetStatus = autofilled.status ?? existingPost.status;
	const isTransitionToPublished =
		targetStatus === 'published' && existingPost.status !== 'published';
	if (isTransitionToPublished || targetStatus === 'scheduled') {
		enforcePublishSeoGate({
			...autofilled,
			categoryId: primaryCategoryId,
			categoryIds: dedupedCategoryIds,
			tagIds: dedupedTagIds,
			publishedAt: existingPost.publishedAt,
			updatedAt: existingPost.updatedAt
		});
	}

	// 6. Password handling: clear when visibility !== 'password_protected'
	let passwordToStore: string | null = null;
	if (autofilled.visibility === 'password_protected') {
		if (autofilled.password && autofilled.password.trim()) {
			passwordToStore = hashPostPassword(autofilled.password);
		} else if (existingPost.password) {
			passwordToStore = existingPost.password;
		} else {
			throw new Error(
				'VALIDATION_ERROR: Password is required when visibility is password_protected.'
			);
		}
	}

	const coverDims = await resolveCoverDimensions(autofilled.coverImage);

	const saveResult = await savePostWithRedirect({
		mode: 'update',
		id: parsed.id,
		actorUserId,
		expectedUpdatedAt: parsed.expectedUpdatedAt,
		forceOverwrite: parsed.forceOverwrite,
		values: {
			title: autofilled.title,
			slug: autofilled.slug,
			excerpt: autofilled.excerpt ?? null,
			content: autofilled.content,
			authorId: autofilled.authorId ?? null,
			coAuthorIds: autofilled.coAuthorIds ?? null,
			categoryId: primaryCategoryId,
			coverImage: autofilled.coverImage || null,
			coverImageAlt: autofilled.coverImageAlt ?? null,
			coverImageCaption: autofilled.coverImageCaption ?? null,
			coverImageWidth: coverDims.width ?? existingPost.coverImageWidth ?? null,
			coverImageHeight: coverDims.height ?? existingPost.coverImageHeight ?? null,
			metaTitle: autofilled.metaTitle ?? null,
			metaDescription: autofilled.metaDescription ?? null,
			ogTitle: autofilled.ogTitle ?? null,
			ogDescription: autofilled.ogDescription ?? null,
			ogImage: autofilled.ogImage || null,
			canonicalUrl: autofilled.canonicalUrl || null,
			focusKeyword: autofilled.focusKeyword ?? null,
			secondaryKeywords: autofilled.secondaryKeywords ?? null,
			robotsNoindex: autofilled.robotsNoindex ?? false,
			robotsNofollow: autofilled.robotsNofollow ?? false,
			schemaType: autofilled.schemaType ?? 'BlogPosting',
			twitterCardType: autofilled.twitterCardType ?? 'summary_large_image',
			twitterTitle: autofilled.twitterTitle ?? null,
			twitterDescription: autofilled.twitterDescription ?? null,
			twitterImage: autofilled.twitterImage || null,
			readingTime,
			wordCount,
			tableOfContents: JSON.stringify(toc),
			faqItems: autofilled.faqItems ?? null,
			status: targetStatus,
			visibility: autofilled.visibility ?? 'public',
			password: passwordToStore,
			template: autofilled.template ?? 'default',
			postFormat: autofilled.postFormat ?? 'standard',
			customFields: autofilled.customFields ?? null,
			featured: autofilled.featured ?? false,
			isPillar: autofilled.isPillar ?? false,
			isSticky: autofilled.isSticky ?? false,
			commentsEnabled: autofilled.commentsEnabled ?? true,
			pingbacksEnabled: autofilled.pingbacksEnabled ?? false,
			language: autofilled.language ?? 'en',
			translationOfId: autofilled.translationOfId ?? null,
			seriesId: autofilled.seriesId ?? null,
			seriesOrder: autofilled.seriesOrder ?? null,
			isFixture: autofilled.isFixture ?? existingPost.isFixture ?? false,
			scheduledAt: autofilled.scheduledAt ? new Date(autofilled.scheduledAt) : null,
			expiresAt: autofilled.expiresAt ? new Date(autofilled.expiresAt) : null
		},
		categoryIds: dedupedCategoryIds,
		tagIds: dedupedTagIds,
		relatedPostIds: dedupedRelatedIds,
		writeRevision: true
	});

	if (transformRes.changes.length > 0) {
		await writeAuditLog({
			actorUserId,
			action: 'post.content_transforms',
			entityType: 'post',
			entityId: saveResult.post.id,
			summary: { changes: transformRes.changes }
		});
	}

	await writeAuditLog({
		actorUserId,
		action: 'post.update',
		entityType: 'post',
		entityId: saveResult.post.id,
		summary: {
			slug: saveResult.post.slug,
			renamedFromSlug: saveResult.renamedFromSlug,
			status: saveResult.post.status,
			rewrittenInternalLinksCount: saveResult.rewrittenInternalLinksCount
		}
	});

	const notifyUrls: string[] = [];
	const cachePaths: string[] = [
		'/blog',
		`/blog/${saveResult.post.slug}`,
		'/rss.xml',
		'/sitemap.xml'
	];
	if (saveResult.renamedFromSlug) {
		cachePaths.push(`/blog/${saveResult.renamedFromSlug}`);
		notifyUrls.push(`https://growyourfaithministries.org/blog/${saveResult.renamedFromSlug}`);
	}
	if (
		saveResult.post.status === 'published' ||
		saveResult.newlyPublished ||
		saveResult.unpublishedFromLive
	) {
		notifyUrls.push(`https://growyourfaithministries.org/blog/${saveResult.post.slug}`);
		invalidatePublicBlogCache(cachePaths);
		notifySearchEnginesAsync(notifyUrls, { waitUntil });
	}

	return {
		...stripPasswordFromPostRow(saveResult.post),
		categoryIds: saveResult.categoryIds,
		tagIds: saveResult.tagIds,
		relatedPostIds: saveResult.relatedPostIds,
		renamedFromSlug: saveResult.renamedFromSlug,
		rewrittenInternalLinksCount: saveResult.rewrittenInternalLinksCount
	};
}

/**
 * Partial update (PATCH semantics): omitted `tagIds`, `categoryIds`, or `relatedPostIds` leave existing pivot rows untouched.
 */
export async function patchPost(
	rawInput: PostPatchInput,
	actorUserId?: string | null,
	waitUntil?: (p: Promise<unknown>) => void
) {
	const existing = await getPostById(rawInput.id);
	if (!existing) {
		throw new Error('POST_NOT_FOUND: Post does not exist or is in Trash.');
	}

	const merged: PostUpdateInput = {
		id: existing.id,
		title: rawInput.title ?? existing.title,
		slug: rawInput.slug ?? existing.slug,
		excerpt: rawInput.excerpt !== undefined ? rawInput.excerpt : existing.excerpt,
		content: rawInput.content ?? existing.content,
		authorId: rawInput.authorId !== undefined ? rawInput.authorId : existing.authorId,
		coAuthorIds: rawInput.coAuthorIds !== undefined ? rawInput.coAuthorIds : existing.coAuthorIds,
		categoryId: rawInput.categoryId !== undefined ? rawInput.categoryId : existing.categoryId,
		categoryIds: rawInput.categoryIds !== undefined ? rawInput.categoryIds : existing.categoryIds,
		tagIds: rawInput.tagIds !== undefined ? rawInput.tagIds : existing.tagIds,
		relatedPostIds:
			rawInput.relatedPostIds !== undefined ? rawInput.relatedPostIds : existing.relatedPostIds,
		coverImage:
			rawInput.coverImage !== undefined ? rawInput.coverImage : (existing.coverImage ?? ''),
		coverImageAlt:
			rawInput.coverImageAlt !== undefined ? rawInput.coverImageAlt : existing.coverImageAlt,
		coverImageCaption:
			rawInput.coverImageCaption !== undefined
				? rawInput.coverImageCaption
				: existing.coverImageCaption,
		metaTitle: rawInput.metaTitle !== undefined ? rawInput.metaTitle : existing.metaTitle,
		metaDescription:
			rawInput.metaDescription !== undefined ? rawInput.metaDescription : existing.metaDescription,
		ogTitle: rawInput.ogTitle !== undefined ? rawInput.ogTitle : existing.ogTitle,
		ogDescription:
			rawInput.ogDescription !== undefined ? rawInput.ogDescription : existing.ogDescription,
		ogImage: rawInput.ogImage !== undefined ? rawInput.ogImage : (existing.ogImage ?? ''),
		canonicalUrl:
			rawInput.canonicalUrl !== undefined ? rawInput.canonicalUrl : (existing.canonicalUrl ?? ''),
		focusKeyword:
			rawInput.focusKeyword !== undefined ? rawInput.focusKeyword : existing.focusKeyword,
		secondaryKeywords:
			rawInput.secondaryKeywords !== undefined
				? rawInput.secondaryKeywords
				: existing.secondaryKeywords,
		robotsNoindex:
			rawInput.robotsNoindex !== undefined ? rawInput.robotsNoindex : existing.robotsNoindex,
		robotsNofollow:
			rawInput.robotsNofollow !== undefined ? rawInput.robotsNofollow : existing.robotsNofollow,
		schemaType:
			(rawInput.schemaType ?? (existing.schemaType as PostUpdateInput['schemaType'])) ||
			'BlogPosting',
		twitterCardType:
			(rawInput.twitterCardType ??
				(existing.twitterCardType as PostUpdateInput['twitterCardType'])) ||
			'summary_large_image',
		twitterTitle:
			rawInput.twitterTitle !== undefined ? rawInput.twitterTitle : existing.twitterTitle,
		twitterDescription:
			rawInput.twitterDescription !== undefined
				? rawInput.twitterDescription
				: existing.twitterDescription,
		twitterImage:
			rawInput.twitterImage !== undefined ? rawInput.twitterImage : (existing.twitterImage ?? ''),
		faqItems: rawInput.faqItems !== undefined ? rawInput.faqItems : existing.faqItems,
		status: (rawInput.status ?? (existing.status as PostUpdateInput['status'])) || 'draft',
		visibility:
			(rawInput.visibility ?? (existing.visibility as PostUpdateInput['visibility'])) || 'public',
		password: rawInput.password,
		template:
			(rawInput.template ?? (existing.template as PostUpdateInput['template'])) || 'default',
		postFormat:
			(rawInput.postFormat ?? (existing.postFormat as PostUpdateInput['postFormat'])) || 'standard',
		customFields:
			rawInput.customFields !== undefined ? rawInput.customFields : existing.customFields,
		featured: rawInput.featured !== undefined ? rawInput.featured : existing.featured,
		isPillar: rawInput.isPillar !== undefined ? rawInput.isPillar : existing.isPillar,
		isSticky: rawInput.isSticky !== undefined ? rawInput.isSticky : existing.isSticky,
		commentsEnabled:
			rawInput.commentsEnabled !== undefined ? rawInput.commentsEnabled : existing.commentsEnabled,
		pingbacksEnabled:
			rawInput.pingbacksEnabled !== undefined
				? rawInput.pingbacksEnabled
				: existing.pingbacksEnabled,
		language: rawInput.language ?? existing.language ?? 'en',
		translationOfId:
			rawInput.translationOfId !== undefined ? rawInput.translationOfId : existing.translationOfId,
		seriesId: rawInput.seriesId !== undefined ? rawInput.seriesId : existing.seriesId,
		seriesOrder: rawInput.seriesOrder !== undefined ? rawInput.seriesOrder : existing.seriesOrder,
		isFixture: rawInput.isFixture !== undefined ? rawInput.isFixture : existing.isFixture,
		scheduledAt:
			rawInput.scheduledAt !== undefined
				? rawInput.scheduledAt
				: (existing.scheduledAt?.toISOString() ?? null),
		expiresAt:
			rawInput.expiresAt !== undefined
				? rawInput.expiresAt
				: (existing.expiresAt?.toISOString() ?? null),
		expectedUpdatedAt: rawInput.expectedUpdatedAt,
		forceOverwrite: rawInput.forceOverwrite ?? false
	};

	const validatedPatch = postPatchSchema.parse(rawInput);
	void validatedPatch;

	return updatePost(merged, actorUserId, waitUntil);
}

export async function quickUpdatePost(
	rawInput: PostQuickUpdateInput,
	actorUserId?: string | null,
	waitUntil?: (p: Promise<unknown>) => void
) {
	const parsed = postQuickUpdateSchema.parse(rawInput);
	const existing = await getPostById(parsed.id);
	if (!existing) {
		throw new Error('POST_NOT_FOUND: Post does not exist or is in Trash.');
	}

	const nextTitle =
		parsed.title !== undefined ? replaceEmEnDashesInPlainText(parsed.title) : existing.title;
	const nextSlug = parsed.slug ?? existing.slug;
	const nextStatus =
		parsed.status ?? (existing.status as PostQuickUpdateInput['status']) ?? 'draft';
	const nextAuthorId = parsed.authorId !== undefined ? parsed.authorId : existing.authorId;
	const nextCategoryId = parsed.categoryId !== undefined ? parsed.categoryId : existing.categoryId;
	const nextFeatured = parsed.featured !== undefined ? parsed.featured : existing.featured;
	const nextIsPillar = parsed.isPillar !== undefined ? parsed.isPillar : existing.isPillar;
	const nextIsSticky = parsed.isSticky !== undefined ? parsed.isSticky : existing.isSticky;

	const nextScheduledAt =
		parsed.scheduledAt !== undefined
			? parsed.scheduledAt
				? new Date(parsed.scheduledAt)
				: null
			: existing.scheduledAt;
	const nextExpiresAt =
		parsed.expiresAt !== undefined
			? parsed.expiresAt
				? new Date(parsed.expiresAt)
				: null
			: existing.expiresAt;

	if (nextStatus === 'scheduled') {
		if (!nextScheduledAt || nextScheduledAt.getTime() < Date.now() - 60_000) {
			throw new Error(
				'VALIDATION_ERROR: A scheduled post requires a scheduledAt timestamp not more than 60 seconds in the past.'
			);
		}
	}

	const categoryIdsForGate = [
		...new Set([...existing.categoryIds, ...(nextCategoryId ? [nextCategoryId] : [])])
	];

	const isTransitionToPublished = nextStatus === 'published' && existing.status !== 'published';
	if (isTransitionToPublished || nextStatus === 'scheduled') {
		enforcePublishSeoGate({
			title: nextTitle,
			slug: nextSlug,
			content: existing.content,
			excerpt: existing.excerpt,
			metaTitle: existing.metaTitle,
			metaDescription: existing.metaDescription,
			coverImage: existing.coverImage,
			coverImageAlt: existing.coverImageAlt,
			coverImageCaption: existing.coverImageCaption,
			ogTitle: existing.ogTitle,
			ogDescription: existing.ogDescription,
			ogImage: existing.ogImage,
			twitterTitle: existing.twitterTitle,
			twitterDescription: existing.twitterDescription,
			authorId: nextAuthorId,
			categoryId: nextCategoryId,
			categoryIds: categoryIdsForGate,
			tagIds: existing.tagIds,
			focusKeyword: existing.focusKeyword,
			secondaryKeywords: existing.secondaryKeywords,
			faqItems: existing.faqItems,
			publishedAt: existing.publishedAt,
			updatedAt: existing.updatedAt
		});
	}

	const toc = extractTocFromHtml(existing.content, nextTitle);

	const saveResult = await savePostWithRedirect({
		mode: 'quick_update',
		id: existing.id,
		actorUserId,
		expectedUpdatedAt: parsed.expectedUpdatedAt,
		values: {
			title: nextTitle,
			slug: nextSlug,
			content: existing.content,
			status: nextStatus,
			authorId: nextAuthorId,
			categoryId: nextCategoryId,
			featured: nextFeatured,
			isPillar: nextIsPillar,
			isSticky: nextIsSticky,
			tableOfContents: JSON.stringify(toc),
			scheduledAt: nextScheduledAt,
			expiresAt: nextExpiresAt
		}
	});

	await writeAuditLog({
		actorUserId,
		action: 'post.quick_update',
		entityType: 'post',
		entityId: saveResult.post.id,
		summary: {
			slug: saveResult.post.slug,
			renamedFromSlug: saveResult.renamedFromSlug,
			status: saveResult.post.status
		}
	});

	if (
		saveResult.post.status === 'published' ||
		saveResult.newlyPublished ||
		saveResult.unpublishedFromLive ||
		saveResult.renamedFromSlug
	) {
		const paths = ['/blog', `/blog/${saveResult.post.slug}`, '/rss.xml', '/sitemap.xml'];
		const urls = [`https://growyourfaithministries.org/blog/${saveResult.post.slug}`];
		if (saveResult.renamedFromSlug) {
			paths.push(`/blog/${saveResult.renamedFromSlug}`);
			urls.push(`https://growyourfaithministries.org/blog/${saveResult.renamedFromSlug}`);
		}
		invalidatePublicBlogCache(paths);
		notifySearchEnginesAsync(urls, { waitUntil });
	}

	return {
		...stripPasswordFromPostRow(saveResult.post),
		categoryIds: saveResult.categoryIds,
		tagIds: saveResult.tagIds,
		relatedPostIds: saveResult.relatedPostIds,
		renamedFromSlug: saveResult.renamedFromSlug
	};
}

export async function autosavePost(
	rawInput: PostAutosaveInput,
	actorUserId?: string | null
): Promise<{
	saved: true;
	deduplicated: boolean;
	revisionId: number;
	createdAt: Date;
}> {
	const parsed = postAutosaveSchema.parse(rawInput);
	const db = await ensureDbReady();

	return db.transaction(async (tx) => {
		const rows = await tx
			.select()
			.from(posts)
			.where(and(eq(posts.id, parsed.id), isNull(posts.deletedAt)))
			.limit(1);

		const existingPost = rows[0];
		if (!existingPost) {
			throw new Error('POST_NOT_FOUND: Post does not exist or is in Trash.');
		}

		if (parsed.expectedUpdatedAt) {
			const expectedMs = Date.parse(parsed.expectedUpdatedAt);
			const actualMs = existingPost.updatedAt.getTime();
			if (!Number.isNaN(expectedMs) && Math.abs(expectedMs - actualMs) > 1) {
				throw new Error(
					'STALE_WRITE: This post was modified by another session. Reload latest or overwrite.'
				);
			}
		}

		// Strip dashes and sanitize content before storing snapshot (Section 7.4 & 8.2)
		const cleanTitle = replaceEmEnDashesInPlainText(parsed.title ?? '');
		const cleanExcerpt =
			parsed.excerpt !== null && parsed.excerpt !== undefined
				? replaceEmEnDashesInPlainText(parsed.excerpt)
				: null;
		const cleanContent = sanitizePostHtml(replaceEmEnDashesInHtml(parsed.content ?? ''));

		// Dedupe: skip insert when snapshot matches the latest revision (Section 7.7)
		const latestRevs = await tx
			.select()
			.from(revisions)
			.where(eq(revisions.postId, parsed.id))
			.orderBy(desc(revisions.createdAt), desc(revisions.id))
			.limit(1);

		const latest = latestRevs[0];
		if (
			latest &&
			latest.titleSnapshot === cleanTitle &&
			latest.contentSnapshot === cleanContent &&
			(latest.excerptSnapshot ?? '') === (cleanExcerpt ?? '')
		) {
			return {
				saved: true,
				deduplicated: true,
				revisionId: latest.id,
				createdAt: latest.createdAt
			};
		}

		const newWordCount = countContentWords(cleanContent);
		const wordCountDelta = newWordCount - (existingPost.wordCount ?? 0);

		const inserted = await tx
			.insert(revisions)
			.values({
				postId: parsed.id,
				userId: actorUserId ?? null,
				titleSnapshot: cleanTitle,
				contentSnapshot: cleanContent,
				excerptSnapshot: cleanExcerpt,
				wordCount: newWordCount,
				wordCountDelta,
				changeType: 'autosave'
			})
			.returning();

		await pruneAutosaveRevisions(tx, parsed.id, AUTOSAVE_RETENTION_LIMIT);

		return {
			saved: true,
			deduplicated: false,
			revisionId: inserted[0].id,
			createdAt: inserted[0].createdAt
		};
	});
}
