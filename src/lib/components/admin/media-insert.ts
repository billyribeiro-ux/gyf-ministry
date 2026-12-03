import type { MediaItem } from '#lib/shared/media-upload';

/** Payload shape and value names are a contract: docs/MEDIA_UI_CONTRACT.md. */
export interface MediaInsertPayload {
	item: MediaItem;
	url: string;
	width: number | null;
	height: number | null;
	alt: string;
	caption: string;
	size: 'thumbnail' | 'medium' | 'large' | 'full';
	align: 'left' | 'center' | 'right' | 'full';
	linkUrl: string;
}
