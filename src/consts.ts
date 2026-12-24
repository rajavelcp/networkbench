// Site-wide settings. Import from anywhere with `import { ... } from '../consts'`.

// The workbench's name, at the end of every tab title and in shared previews, and the domain it
// is served at (the logo, preview images and the contact form's subject).
export const SITE_NAME = 'Network Bench';
export const SITE_DOMAIN = 'networkbench.net';
// Who builds it: in the footer, on the About page and as the author search engines read.
export const AUTHOR = 'Rajavel Pachamuthu';
// The home page's search description. It leads with the tools, as the page does; the author
// comes after.
export const SITE_DESCRIPTION =
	'A workbench for network engineers: ACL, BGP, OSPF and QoS analysis, config audit and remediation, plus everyday calculators and lookups. By Rajavel Pachamuthu.';

export const NAV = [
	{ href: '/tools/', label: 'Tools' },
	{ href: '/about/', label: 'About' },
	{ href: '/contact/', label: 'Contact' },
];

// Web3Forms access key for the contact form. It's public by design: it can only send to the
// inbox registered with it.
export const WEB3FORMS_KEY = 'a3fd985a-11de-4965-a0a9-7429ab778457';

export const LINKS = {
	contact: '/contact/',
	privacy: '/privacy/',
	// This site's public repository, for reading and checking: it has no license, so do not call it
	// open source.
	source: 'https://github.com/rajavelcp/networkbench',
	// The personal site: background and certifications. This site is the workbench.
	personal: 'https://rajavel.me/',
	linkedin: 'https://www.linkedin.com/in/rajavel',
	github: 'https://github.com/rajavelcp',
	bluesky: 'https://bsky.app/profile/rajavel.bsky.social',
	credly: 'https://www.credly.com/users/rajavel/badges',
};
