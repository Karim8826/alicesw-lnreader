import { fetchText } from '@libs/fetch';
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
  version = '0.1.0';
  icon = 'siteNotAvailable.png';
  filters = undefined;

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
    const url = this.site + '/search?sort=latest&page=' + page;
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

    return novels;
  }

  async parseNovel(novelPath: string): Promise<Plugin.SourceNovel> {
    const path = novelPath.startsWith('/') ? novelPath : '/' + novelPath;
    if (!/^\/books\/\d+/.test(path)) {
      throw new Error('[AliceSW] Invalid novel path: ' + novelPath);
    }

    const $ = loadHTML(await this.getPage(this.site + path));
    const pageText = cleanText($('body').text());
    const rawName = cleanText(
      $('h1').first().text() ||
        $('meta[property="og:title"]').attr('content') ||
        '',
    );
    const rawCover =
      $('meta[property="og:image"]').attr('content') ||
      $('.book-cover img').first().attr('src') ||
      $('img[alt]').filter((_i, el) => $(el).attr('alt') === rawName).first().attr('src');

    const authorLink = $('a[href*="/author/"]').first();
    let rawAuthor = cleanText(authorLink.text());
    if (!rawAuthor) {
      const authorLabel = $('body *')
        .filter((_i, el) => $(el).children().length === 0 && cleanText($(el).text()) === '作者')
        .first();
      rawAuthor = cleanText(authorLabel.parent().text().replace(/^作者\s*/, ''));
    }

    const rawGenres = $('.work-tag, a[href*="category"], a[href*="tag"]')
      .map((_i, el) => cleanText($(el).text()))
      .get()
      .filter(Boolean);
    const uniqueGenres = Array.from(new Set(rawGenres));

    let rawSummary =
      $('meta[property="og:description"]').attr('content') ||
      $('meta[name="description"]').attr('content') ||
      '';
    const introHeading = $('h2, h3').filter((_i, el) =>
      cleanText($(el).text()).includes('作品简介'),
    ).first();
    if (introHeading.length) {
      const introContainer = introHeading.parent();
      const introText = cleanText(
        introContainer.find('p').text() || introContainer.text().replace(introHeading.text(), ''),
      );
      if (introText) rawSummary = introText;
    }

    const rawStatus = /已完结|完结/.test(pageText)
      ? NovelStatus.Completed
      : /连载中|连载/.test(pageText)
        ? NovelStatus.Ongoing
        : NovelStatus.Unknown;

    const chapters: Plugin.ChapterItem[] = [];
    const seenChapters = new Set<string>();
    $('a[href^="/read/"]').each((_index, element) => {
      const link = $(element);
      const chapterPath = link.attr('href')?.trim();
      let chapterName = cleanText(link.text());
      if (!chapterPath || !/^\/read\/\d+/.test(chapterPath)) return;

      chapterName = chapterName
        .replace(/\s*[\d,.]+\s*字[\s\S]*$/, '')
        .replace(/\s*·\s*\d{4}[./-]\d{1,2}[./-]\d{1,2}[\s\S]*$/, '')
        .trim();
      if (!chapterName || seenChapters.has(chapterPath)) return;

      seenChapters.add(chapterPath);
      const numberMatch = chapterName.match(/第\s*(\d+(?:\.\d+)?)\s*章/);
      chapters.push({
        name: (chapterName),
        path: chapterPath,
        chapterNumber: numberMatch ? Number(numberMatch[1]) : chapters.length + 1,
      });
    });

    const [name, author, summary, genres, translatedChapters] = await Promise.all([
      translateMetadata(rawName),
      translateMetadata(rawAuthor),
      translateMetadata(rawSummary),
      translateMetadata(uniqueGenres.join(',')),
      Promise.all(chapters.map(async chapter => ({
        ...chapter,
        name: (await translateMetadata(chapter.name)) || chapter.name,
      }))),
    ]);

    return {
      path,
      name: name || rawName || 'Untitled',
      cover: absoluteUrl(rawCover),
      author,
      summary,
      genres,
      status: rawStatus,
      chapters: translatedChapters,
    };
  }

  async parseChapter(chapterPath: string): Promise<string> {
    const path = chapterPath.startsWith('/') ? chapterPath : '/' + chapterPath;
    if (!/^\/read\/\d+/.test(path)) {
      throw new Error('[AliceSW] Invalid chapter path: ' + chapterPath);
    }

    const $ = loadHTML(await this.getPage(this.site + path));
    let content = $(
      '#chapter-content, .chapter-content, .reader-content, [data-testid="chapter-content"]',
    ).first();

    if (!content.length) content = $('main article').first();
    if (!content.length) content = $('main').first();
    if (!content.length) throw new Error('[AliceSW] Chapter content not found');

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

    const html = (content.html() || '').trim();
    if (cleanText(content.text()).length < 100) {
      throw new Error('[AliceSW] No readable chapter content found');
    }
    return html;
  }

  resolveUrl = (path: string) =>
    /^https?:\/\//i.test(path) ? path : this.site + (path.startsWith('/') ? path : '/' + path);
}

export default new AliceSWPlugin();
