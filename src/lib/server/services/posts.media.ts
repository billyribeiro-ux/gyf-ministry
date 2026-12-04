import { and, inArray, isNull } from 'drizzle-orm';
import { type MediaDimensionLookupItem } from '../../shared/seo/content-transform';
import { ensureDbReady } from '../db';
import { media } from '../db/schema';

export async function lookupActiveMediaByUrls(
	urls: string[]
): Promise<Map<string, MediaDimensionLookupItem>> {
	const map = new Map<string, MediaDimensionLookupItem>();
	const cleanUrls = Array.from(new Set(urls.map((u) => u.trim()).filter(Boolean)));
	if (cleanUrls.length === 0) return map;

	const targetSet = new Set(cleanUrls);
	const candidateBlobUrls = new Set<string>(cleanUrls);
	for (const u of cleanUrls) {
		const baseCandidate = u.replace(
			/-(?:\d+w|thumb|medium|large|full|crop-[a-z0-9x]+)(?=\.[a-z0-9]+$)/i,
			''
		);
		candidateBlobUrls.add(baseCandidate);
	}

	const db = await ensureDbReady();
	let rows = await db
		.select({
			blobUrl: media.blobUrl,
			variantsJson: media.variantsJson,
			width: media.width,
			height: media.height,
			altText: media.altText
		})
		.from(media)
		.where(and(isNull(media.deletedAt), inArray(media.blobUrl, Array.from(candidateBlobUrls))));

	const populateMap = (mediaRows: typeof rows) => {
		for (const r of mediaRows) {
			if (targetSet.has(r.blobUrl)) {
				map.set(r.blobUrl, {
					blobUrl: r.blobUrl,
					width: r.width,
					height: r.height,
					altText: r.altText
				});
			}
			if (r.variantsJson && typeof r.variantsJson === 'object') {
				for (const variant of Object.values(r.variantsJson)) {
					if (variant?.url && targetSet.has(variant.url)) {
						map.set(variant.url, {
							blobUrl: variant.url,
							width: variant.width ?? r.width,
							height: variant.height ?? r.height,
							altText: r.altText
						});
					}
				}
			}
		}
	};

	populateMap(rows);

	if (map.size < targetSet.size) {
		rows = await db
			.select({
				blobUrl: media.blobUrl,
				variantsJson: media.variantsJson,
				width: media.width,
				height: media.height,
				altText: media.altText
			})
			.from(media)
			.where(isNull(media.deletedAt));
		populateMap(rows);
	}

	return map;
}

export async function resolveCoverDimensions(
	coverUrl: string | null | undefined
): Promise<{ width: number | null; height: number | null }> {
	if (!coverUrl || !coverUrl.trim()) return { width: null, height: null };
	const map = await lookupActiveMediaByUrls([coverUrl.trim()]);
	const hit = map.get(coverUrl.trim());
	return {
		width: hit?.width ?? null,
		height: hit?.height ?? null
	};
}
