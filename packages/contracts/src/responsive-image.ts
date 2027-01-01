/**
 * Canonical responsive-image profiles shared by producers and consumers.
 * Array order is the public rendition order.
 */
export const RESPONSIVE_IMAGE_PROFILES = [
	{ profile: 'CARD_480', token: 'card-480', width: 480 },
	{ profile: 'DISPLAY_960', token: 'display-960', width: 960 },
] as const;

export type ResponsiveImageProfile = (typeof RESPONSIVE_IMAGE_PROFILES)[number]['profile'];

export function isTemporaryPosterName(name?: string): boolean {
	return typeof name === 'string' && /^pcu-temporary-[1-9][0-9]*-[0-9a-f]{16}-v2\.png$/.test(name);
}

export type ResponsiveImage = {
	isTemporaryPoster?: true;
	original: {
		url: string;
		width?: number;
		height?: number;
	};
	renditions: Array<{
		profile: ResponsiveImageProfile;
		url: string;
		width: number;
		height: number;
	}>;
};
