import { fetchText, fetchViaWebview } from '@libs/fetch';
import { FilterTypes, Filters } from '@libs/filterInputs';
import { Plugin } from '@/types/plugin';
import { load as loadHTML } from 'cheerio';
import { NovelStatus } from '@libs/novelStatus';

const TRANSLATE_URL =
  'https://translate.googleapis.com/translate_a/single?client=gtx&sl=zh-CN&tl=en&dt=t&q=';

const translationCache: Record<string, string> = {};

const absoluteUrl = (url?: string): string | undefined => {
  if (!url) return undefined;
  if (/^https?:\/\//i.test(url)) return url;
  if (url.startsWith('//')) return 'https:' + url;
  return 'https://www.alicesw.com' + (url.startsWith('/') ? url : '/' + url);
};

const cleanText = (value: string): string =>
  value.replace(/\s+/g, ' ').replace(/\u00a0/g, ' ').trim();

const hasChinese = (value: string): boolean =>
  /[\u3400-\u9fff]/.test(value);

async function translateChunk(value: string): Promise<string> {
  if (!value || !hasChinese(value)) return value;
  if (translationCache[value]) return translationCache[value];

  try {
    const response = await fetchText(TRANSLATE_URL + encodeURIComponent(value));
    const parsed = JSON.parse(response);
    const translated = Array.isArray(parsed?.[0])
      ? parsed[0]
          .map((segment: unknown[]) => String(segment?.[0] || ''))
          .join('')
          .trim()
      : '';

    if (translated) {
      translationCache[value] = translated;
      return translated;
    }
  } catch {
    // Translation is best-effort: keep the original metadata if the service fails.
  }

  translationCache[value] = value;
  return value;
}

async function translateMetadata(value?: string): Promise<string | undefined> {
  if (!value) return undefined;
  const normalized = value.trim();
  if (!hasChinese(normalized)) return normalized;

  // Keep requests short enough for the public translation endpoint.
  const chunks: string[] = [];
  for (let offset = 0; offset < normalized.length; offset += 700) {
    chunks.push(normalized.slice(offset, offset + 700));
  }

  const translated: string[] = [];
  for (const chunk of chunks) translated.push(await translateChunk(chunk));
  return translated.join('');
}

class AliceSWPlugin implements Plugin.PluginBase {
  id = 'alicesw';
  name = 'AliceSW';
  site = 'https://www.alicesw.com';
  version = '0.2.5';
  icon = 'coverNotAvailable.webp';
  filters = {
    order: {
      label: 'Browse order',
      options: [
        { label: 'Recently updated', value: 'latest' },
        { label: 'Popular', value: 'popular' },
      ],
      type: FilterTypes.Picker,
      value: 'latest',
    },
  } satisfies Filters;

  private readonly requestHeaders = {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      Accept:
        'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.7',
      Referer: 'https://www.alicesw.com/',
    },
  };

  async popularNovels(
    pageNo: number,
    _options: Plugin.PopularNovelsOptions<typeof this.filters>,
  ): Promise<Plugin.NovelItem[]> {
    const page = Math.max(1, Math.floor(pageNo || 1));
    const order = _options.filters?.order?.value || 'latest';
    const url =
      order === 'popular'
        ? this.site + '/rankings?page=' + page
        : this.site + '/search?sort=latest&page=' + page;
    return this.parseNovelCards(await this.getPage(url));
  }

  async searchNovels(
    searchTerm: string,
    pageNo: number,
  ): Promise<Plugin.NovelItem[]> {
    const page = Math.max(1, Math.floor(pageNo || 1));
    const url =
      this.site +
      '/search?q=' +
      encodeURIComponent(searchTerm.trim()) +
      '&page=' +
      page;
    return this.parseNovelCards(await this.getPage(url));
  }

  private async getPage(url: string): Promise<string> {
    const html = await fetchText(url, this.requestHeaders);
    if (!html) throw new Error('[AliceSW] Empty response from ' + url);
    if (/captcha|cloudflare ray id/i.test(html)) {
      throw new Error('Cloudflare is blocking requests. Try again later.');
    }
    return html;
  }

  private async parseNovelCards(html: string): Promise<Plugin.NovelItem[]> {
    const $ = loadHTML(html);
    const novels: Plugin.NovelItem[] = [];
    const seen = new Set<string>();

    $('article.book-feature').each((_index, element) => {
      const card = $(element);
      const link = card.find('a.book-feature__link').first();
      const path = link.attr('href')?.trim();
      const name = cleanText(
        card.find('.book-title').first().text() ||
          card.find('h3').first().text(),
      );
      const cover = absoluteUrl(
        card.find('.book-feature__cover img').first().attr('src') ||
          card.find('.book-feature__cover img').first().attr('data-src'),
      );

      if (!path || !name || !/^\/books\/\d+/.test(path) || seen.has(path)) {
        return;
      }

      seen.add(path);
      novels.push({ name, path, cover });
    });

    // Translate listing titles too: these are displayed before parseNovel runs.
    return Promise.all(
      novels.map(async novel => ({
        ...novel,
        name: (await translateMetadata(novel.name)) || novel.name,
      })),
    );
  }

  async parseNovel(novelPath: string): Promise<Plugin.SourceNovel> {
    const path = novelPath.startsWith('/') ? novelPath : '/' + novelPath;
    if (!/^\/books\/\d+/.test(path)) {
      throw new Error('[AliceSW] Invalid novel path: ' + novelPath);
    }

    const html = await this.getPage(this.site + path);
    const $ = loadHTML(html);
    const rawName = cleanText(
      $('h1[class*="page_title"]').first().text() ||
        $('meta[property="og:title"]').attr('content') ||
        '',
    );
    // AliceSW's og:image is often the site's generic logo. The real book
    // cover is stored in the server-rendered initialBook.cover_url field.
    const embeddedCover = html.match(/\\?"cover_url\\?"\s*:\s*\\?"([^"\\]+)\\?"/)?.[1];
    const coverId = embeddedCover?.split('/api/v1/media/')[1]?.split(/[?/#]/)[0];
    const rawCover = coverId
      ? 'https://img.321cdn.com/api/v1/media/t/480/' + coverId
      : absoluteUrl(embeddedCover) ||
        absoluteUrl($('meta[property="og:image"]').attr('content')) ||
        absoluteUrl($('meta[name="twitter:image"]').attr('content'));

    const credits = $('div[class*="page_credit"]');
    const rawAuthor = cleanText(
      credits
        .filter((_index, element) =>
          cleanText($(element).find('span').first().text()) === '作者',
        )
        .first()
        .text()
        .replace(/^作者\s*/, ''),
    );
    const rawCategory = cleanText(
      credits
        .filter((_index, element) =>
          cleanText($(element).find('span').first().text()) === '分类',
        )
        .first()
        .text()
        .replace(/^分类\s*/, ''),
    );

    const rawSummary = cleanText(
      $('p[class*="page_summary"]').first().text() ||
        $('meta[property="og:description"]').attr('content') ||
        $('meta[name="description"]').attr('content') ||
        '',
    );
    const rawGenres = $('div[class*="page_tags"] .work-tag')
      .map((_index, element) =>
        cleanText(
          $(element).find('.tag-label__name').first().text() ||
            $(element).text(),
        ),
      )
      .get()
      .filter(Boolean);
    const uniqueGenres = Array.from(new Set(rawGenres));

    const stats = $('div[class*="page_stats"] span')
      .map((_index, element) => cleanText($(element).text()))
      .get()
      .filter(Boolean);
    const rawWordCount = stats.find(value => /字$/.test(value));

    const chapterHeading = $('h2')
      .filter((_index, element) =>
        cleanText($(element).text()).includes('章节目录'),
      )
      .first()
      .text();
    const chapterCountMatch = chapterHeading.match(/([\d,]+)\s*章/);
    const totalChapterCount = chapterCountMatch
      ? Number(chapterCountMatch[1].replace(/,/g, ''))
      : undefined;

    const badgeText = cleanText($('span[class*="page_badge"]').text());
    const rawStatus = /已完结|完结/.test(badgeText)
      ? NovelStatus.Completed
      : /连载中|连载/.test(badgeText)
        ? NovelStatus.Ongoing
        : NovelStatus.Unknown;

    // AliceSW server-renders the first ten chapters in its initial page payload.
    const chapters: Plugin.ChapterItem[] = [];
    $('a[class*="ChapterList_row"][href^="/read/"]')
      .slice(0, 10)
      .each((index, element) => {
        const link = $(element);
        const chapterPath = link.attr('href')?.trim();
        const rawChapterName = cleanText(
          link.find('[class*="ChapterList_title"]').first().text() ||
            link.text(),
        );
        if (
          !chapterPath ||
          !/^\/read\/\d+/.test(chapterPath) ||
          !rawChapterName
        ) {
          return;
        }

        const numberMatch = rawChapterName.match(/第\s*(\d+(?:\.\d+)?)\s*章/);
        const meta = cleanText(
          link.find('[class*="ChapterList_meta"]').first().text(),
        );
        const dateMatch = meta.match(
          /(\d{4})[./-](\d{1,2})[./-](\d{1,2})/,
        );

        chapters.push({
          name: rawChapterName,
          path: chapterPath,
          chapterNumber: numberMatch ? Number(numberMatch[1]) : index + 1,
          releaseTime: dateMatch
            ? dateMatch
                .slice(1)
                .map(part => part.padStart(2, '0'))
                .join('-')
            : undefined,
        });
      });

    const [name, author, summary, category, genres, translatedChapters] =
      await Promise.all([
        translateMetadata(rawName),
        translateMetadata(rawAuthor),
        translateMetadata(rawSummary),
        translateMetadata(rawCategory),
        translateMetadata(uniqueGenres.join(', ')),
        Promise.all(
          chapters.map(async chapter => ({
            ...chapter,
            name: (await translateMetadata(chapter.name)) || chapter.name,
          })),
        ),
      ]);

    const wordCountMatch = rawWordCount?.match(/([\d,.]+)\s*(万)?字/);
    const wordCount = wordCountMatch
      ? Math.round(
          Number(wordCountMatch[1].replace(/,/g, '')) *
            (wordCountMatch[2] ? 10000 : 1),
        ).toLocaleString('en-US') + ' words'
      : rawWordCount;
    const novelUrl = this.site + path;

    const metadataLines = [
      category ? 'Category: ' + category : '',
      totalChapterCount !== undefined
        ? 'Total chapters: ' + totalChapterCount.toLocaleString('en-US')
        : '',
      wordCount ? 'Word count: ' + wordCount : '',
      'Preview: first ' +
        translatedChapters.length +
        (totalChapterCount !== undefined
          ? ' of ' + totalChapterCount.toLocaleString('en-US') + ' chapters'
          : ' chapters'),
      'Full novel download: https://linktoepub.com/',
      'AliceSW novel URL (long-press this line to copy):',
      novelUrl,
    ].filter(Boolean);

    return {
      path,
      name: name || rawName || 'Untitled',
      cover: absoluteUrl(rawCover),
      author,
      summary: [summary, metadataLines.join('\n')].filter(Boolean).join('\n\n'),
      genres,
      status: rawStatus,
      chapters: translatedChapters,
      info: [
        { label: 'LinkToEpub', value: 'https://linktoepub.com/' },
        { label: 'AliceSW URL', value: novelUrl },
      ],
    };
  }

  async parseChapter(chapterPath: string): Promise<string> {
    const path = chapterPath.startsWith('/') ? chapterPath : '/' + chapterPath;
    if (!/^\/read\/\d+/.test(path)) {
      throw new Error('[AliceSW] Invalid chapter path: ' + chapterPath);
    }

    const chapterUrl = this.site + path;

    // LNReader's authenticated WebView bridge uses the site's WebView cookie
    // session, including a login performed in the visible AliceSW WebView.
    let html = '';
    try {
      const webviewResponse = await fetchViaWebview(chapterUrl, {
        timeoutMs: 30000,
        settleMs: 500,
      });
      if (webviewResponse.ok) html = webviewResponse.html;
    } catch {
      // Public chapters can still load through the normal HTTP fallback.
    }

    if (!html) html = await this.getPage(chapterUrl);

    const $ = loadHTML(html);
    let content = $(
      '[class*="ChapterContent_content"], #chapter-content, .chapter-content, .reader-content, [data-testid="chapter-content"]',
    ).first();

    const pageText = cleanText($('body').text());
    const authRequired =
      /请先登录|请登录|登录后|登入后|登录继续|会员专享|付费章节|VIP章节|sign in to continue|log in to continue|authentication required/i.test(
        pageText,
      );

    if (!content.length && authRequired) {
      throw new Error(
        '[AliceSW] Authentication required. Open this novel in AliceSW WebView, sign in, return to LNReader, then retry the chapter.',
      );
    }

    if (!content.length) content = $('main article').first();
    if (!content.length) content = $('main').first();
    if (!content.length) {
      throw new Error('[AliceSW] Chapter content not found');
    }

    content
      .find(
        'script, style, iframe, nav, header, footer, button, .chapter-nav, .reader-toolbar, [class*="ad"], [id*="ad"]',
      )
      .remove();

    const paragraphs = content
      .find('p')
      .map((_index, element) => cleanText($(element).text()))
      .get()
      .filter(Boolean);

    // Chapter prose is deliberately returned unchanged; only metadata is translated.
    if (paragraphs.join('').length > 100) {
      return paragraphs.map(paragraph => '<p>' + paragraph + '</p>').join('\n');
    }

    const contentHtml = (content.html() || '').trim();
    if (cleanText(content.text()).length < 100) {
      throw new Error('[AliceSW] No readable chapter content found');
    }
    return contentHtml;
  }

  resolveUrl = (path: string) =>
    /^https?:\/\//i.test(path) ? path : this.site + (path.startsWith('/') ? path : '/' + path);
}

export default new AliceSWPlugin();
