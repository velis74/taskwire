import { defineConfig } from 'vitepress';

// User-facing documentation only; the specification in `design/` is outside the VitePress source root.
export default defineConfig({
  title: 'taskwire',
  description:
    'Nested progress, awaitable dialogs where the first answer wins across tabs, sticky cancellation and collectable results for long-running jobs. Python and TypeScript.',
  // Icon and canonical URL under the `--base` given to the build; VitePress does not prefix `head` entries.
  transformHead({ pageData, siteConfig }) {
    const base = siteConfig.site.base;
    const path = pageData.relativePath.replace(/(^|\/)index\.md$/, '$1').replace(/\.md$/, '.html');
    return [
      ['link', { rel: 'icon', type: 'image/svg+xml', href: `${base}taskwire-icon.svg` }],
      ['link', { rel: 'canonical', href: `https://docs.velis.si${base}${path}` }],
    ];
  },
  themeConfig: {
    logo: '/taskwire-icon.svg',
    nav: [
      { text: 'Home', link: '/' },
      { text: 'Guide', link: '/guide/getting-started' },
      { text: 'API Reference', link: '/api/python' },
    ],
    sidebar: {
      '/guide/': [
        {
          text: 'Guide',
          items: [
            { text: 'Getting started', link: '/guide/getting-started' },
            { text: 'Progress and nesting', link: '/guide/progress' },
            { text: 'Dialogs', link: '/guide/dialogs' },
            { text: 'Cancellation', link: '/guide/cancellation' },
            { text: 'Collectable results', link: '/guide/results' },
            { text: 'Several operations', link: '/guide/several-operations' },
            { text: 'Long-running requests', link: '/guide/long-running-requests' },
            { text: 'Transports', link: '/guide/transports' },
            { text: 'Tracking calls', link: '/guide/tracking-calls' },
            { text: 'The WebSocket transport', link: '/guide/websockets' },
            { text: 'fastapi-viewsets integration', link: '/guide/fastapi-viewsets' },
            { text: 'Testing progress', link: '/guide/testing' },
            { text: 'Error codes', link: '/guide/error-codes' },
            { text: 'Changelog', link: '/guide/changelog' },
            { text: 'Migration guide', link: '/guide/migration' },
          ],
        },
      ],
      '/api/': [
        {
          text: 'API reference',
          items: [
            { text: 'Python', link: '/api/python' },
            { text: 'TypeScript', link: '/api/typescript' },
          ],
        },
      ],
    },
    socialLinks: [{ icon: 'github', link: 'https://github.com/velis74/taskwire' }],
    footer: { message: 'Released under the MIT License.' },
  },
});
