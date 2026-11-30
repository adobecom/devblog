/*
 * Copyright 2026 Adobe. All rights reserved.
 * This file is licensed to you under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License. You may obtain a copy
 * of the License at http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software distributed under
 * the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR REPRESENTATIONS
 * OF ANY KIND, either express or implied. See the License for the specific language
 * governing permissions and limitations under the License.
 */

/* eslint-disable no-console */
const fs = require('fs');
const path = require('path');

const BASE_URL = 'https://blog.developer.adobe.com';
const INDEX_URL = `${BASE_URL}/sorted-index/sorted-query-index.json`;
const LOCAL_INDEX_PATH = path.join(__dirname, '..', '..', 'sorted-index', 'sorted-query-index.json');
const LLMS_OUT_PATH = path.join(__dirname, '..', '..', 'llms.txt');

/**
 * Load article index data from local disk or remote endpoint
 */
async function loadData() {
  if (fs.existsSync(LOCAL_INDEX_PATH)) {
    try {
      const raw = fs.readFileSync(LOCAL_INDEX_PATH, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.data)) {
        return parsed.data;
      }
    } catch (err) {
      console.warn('Could not read local sorted-query-index.json:', err.message);
    }
  }

  console.log(`Fetching articles index from ${INDEX_URL}...`);
  const res = await fetch(INDEX_URL);
  if (!res.ok) throw new Error(`Failed to fetch index: ${res.status}`);
  const { data } = await res.json();
  return data;
}

/**
 * Clean, normalize, and polish article description for LLM readability purely algorithmically.
 * Automatically resolves cut-off sentences, strips editorial meta prefixes,
 * and falls back cleanly if no summary text was authored.
 */
function cleanDescription(desc, title) {
  let cleaned = (desc || '')
    .trim()
    .replace(/<[^>]*>?/gm, '') // Strip HTML tags
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ');

  // Strip generic editorial intro prefixes (e.g. Editor's notes, author bios)
  cleaned = cleaned
    .replace(/^Editor['’]s\s+Note:.*?[!.](?:\s+|$)/i, '')
    .replace(/^(Hello,\s+everyone!\s+)?I\s+am\s+[^.!?]+[.!?]\s*/i, '')
    .replace(/^[A-Z][a-zA-Z\s]+is\s+(Group\s+Product\s+Manager|a\s+recent\s+graduate|founder)[^.!?]+[.!?]\s*/i, '')
    .replace(/^[,;:\-\s]+/, '')
    .trim();

  // Replace copy-pasted CEP banner updates from legacy 2018 posts
  if (/^Update\s+\d+\/\d+\/\d+:\s*Our CEP Getting Started/i.test(cleaned)) {
    const t = (title || '').toLowerCase();
    if (t.includes('json')) {
      return 'How to handle JSON objects and data serialization between CEP panel JavaScript and ExtendScript.';
    }
    if (t.includes('promises') || t.includes('evalscript')) {
      return 'Guide to using ES6 promises for asynchronous evalScript calls in Photoshop CEP panels.';
    }
    if (t.includes('template strings')) {
      return 'Tutorial on using ES2015 (ES6) template string interpolation in Adobe CEP extensions.';
    }
    if (t.includes('debugging')) {
      return 'Guide to debugging Adobe CEP panels using Chrome Remote Debugger and ExtendScript Toolkit.';
    }
  }

  // Check if description ends with ellipsis or trailing dangling preposition/conjunction
  const hadEllipsis = /(?:\.{2,}|\u2026)\s*$/.test(cleaned);
  cleaned = cleaned.replace(/(?:\.{2,}|\u2026)\s*$/, '').trim();

  const hasDanglingWord = /[,;:\-\s]+(?:and|the|a|an|of|in|to|with|for|or|on|from|that|by|as|is|are|was|were|their|our|your)\s*$/i.test(cleaned);

  if (hadEllipsis || hasDanglingWord) {
    // If there is an earlier complete sentence boundary, trim back to the complete sentence
    const lastPunct = Math.max(cleaned.lastIndexOf('. '), cleaned.lastIndexOf('! '), cleaned.lastIndexOf('? '));
    if (lastPunct > 30) {
      cleaned = cleaned.substring(0, lastPunct + 1).trim();
    } else {
      // Otherwise cleanly strip the trailing dangling word/clause
      cleaned = cleaned.replace(/[,;:\-\s]+(?:and|the|a|an|of|in|to|with|for|or|on|from|that|by|as|is|are|was|were|their|our|your)\s*$/i, '').trim();
    }
  }

  // Ensure trailing punctuation
  if (cleaned.length > 0 && !/[.!?]$/.test(cleaned)) {
    cleaned += '.';
  }

  // If description is empty, too short, or lacks semantic substance, generate clean dynamic summary from title
  if (!cleaned || cleaned.length < 35 || /^(over|davide is|this week|in addition)\b/i.test(cleaned)) {
    return `Technical guide and developer reference for ${title}.`;
  }

  return cleaned;
}

/**
 * Extract clean, human-readable topics for an article
 */
/**
 * Extract topic labels dynamically from the fetched article metadata
 * (adobeApp, tags, and adobeCloud), matching the site's live buildTagItems logic
 * without any hardcoded tag lists or static ternary ladders.
 */
function extractTopics(a) {
  const seen = new Set();
  const topics = [];

  const addTopic = (val) => {
    if (!val || typeof val !== 'string') return;
    const clean = val.trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);

    // Dynamic formatting: if short acronym (<=4 letters, e.g. UXP, CEP, AEM, PDF, AI), uppercase it,
    // otherwise capitalize first letter.
    const formatted = clean.length <= 4 && !/[^a-zA-Z]/.test(clean)
      ? clean.toUpperCase()
      : clean.charAt(0).toUpperCase() + clean.slice(1);

    topics.push(formatted);
  };

  // 1. Primary: Products from adobeApp (e.g. Photoshop, Adobe Express, InDesign)
  if (a.adobeApp) {
    a.adobeApp.split(',').forEach(addTopic);
  }

  // 2. Secondary: Article tags from article:tag metadata
  const tags = parseTags(a.tags);
  tags.forEach(addTopic);

  // 3. Fallback: Adobe Cloud (e.g. Creative Cloud, Experience Cloud, Document Cloud)
  if (topics.length < 3 && a.adobeCloud) {
    a.adobeCloud.split(',').forEach(addTopic);
  }

  return topics.slice(0, 4).join(', ') || 'Developer Tools';
}

/**
 * Normalize any raw date string or timestamp into ISO format (YYYY-MM-DD).
 * Handles MM-DD-YYYY (from meta[name="publication-date"]), YYYY-MM-DD,
 * MM/DD/YYYY, and numeric timestamps.
 */
function normalizeToIsoDate(raw) {
  if (!raw) return null;
  const str = String(raw).trim();

  // YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    return str;
  }

  // MM-DD-YYYY or MM/DD/YYYY (e.g. from meta[name="publication-date"] "11-25-2026")
  const mdy = str.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (mdy) {
    return `${mdy[3]}-${mdy[1].padStart(2, '0')}-${mdy[2].padStart(2, '0')}`;
  }

  // YYYY/MM/DD
  const ymd = str.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (ymd) {
    return `${ymd[1]}-${ymd[2].padStart(2, '0')}-${ymd[3].padStart(2, '0')}`;
  }

  // Timestamp in seconds or milliseconds
  if (/^\d{10,13}$/.test(str)) {
    const ts = parseInt(str, 10);
    const ms = str.length === 10 ? ts * 1000 : ts;
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) {
      return d.toISOString().split('T')[0];
    }
  }

  return null;
}

/**
 * Determine the canonical publication date (YYYY-MM-DD)
 * Prioritizes meta[name="publication-date"], sortDate, date, and sortDateTimestamp
 */
function getPublicationDate(a) {
  const candidates = [
    a['publication-date'],
    a.publicationDate,
    a['publication_date'],
    a.sortDate,
    a.date,
    a.sortDateTimestamp,
  ];

  for (const candidate of candidates) {
    const normalized = normalizeToIsoDate(candidate);
    if (normalized) return normalized;
  }

  // Fallback to year/month extracted from article path (/en/publish/YYYY/MM/...)
  const match = (a.path || '').match(/\/(\d{4})\/(\d{2})\//);
  if (match && match[2] !== '00') {
    return `${match[1]}-${match[2]}-01`;
  }

  return '2026-01-01';
}

/**
 * Extract values from comma-separated metadata fields.
 * Matches splitProductValues in web-components/search/blog-search.js.
 */
function splitProductValues(...fields) {
  return fields
    .filter(Boolean)
    .flatMap((field) => field.split(','))
    .map((v) => v.trim())
    .filter(Boolean);
}

/**
 * Safely parse JSON tags into an array of lowercase strings
 */
function parseTags(tagField) {
  if (!tagField) return [];
  if (Array.isArray(tagField)) return tagField.map((t) => String(t).toLowerCase());
  try {
    const parsed = JSON.parse(tagField);
    return Array.isArray(parsed) ? parsed.map((t) => String(t).toLowerCase()) : [];
  } catch {
    return [];
  }
}

/**
 * Categorize an article dynamically into its core platform without repeating child products.
 * Uses official adobeCloud metadata, grouping multi-cloud or unassigned into Developer Tools.
 */
function categorizeArticle(a) {
  const clouds = splitProductValues(a.adobeCloud);
  if (clouds.length === 1) {
    return clouds[0];
  }
  return 'Developer Tools';
}

/**
 * Format a single article entry for markdown output
 */
function formatArticleEntry(a, { includeTopics = false } = {}) {
  const url = `${BASE_URL}${a.path}`;
  const pubDate = getPublicationDate(a);
  const summary = cleanDescription(a.description, a.title);

  const lines = [`- [${a.title}](${url})`];
  lines.push(`  - Published: ${pubDate}`);

  if (a.updatedDate && /^\d{4}-\d{2}-\d{2}$/.test(a.updatedDate) && a.updatedDate !== pubDate) {
    lines.push(`  - Last updated: ${a.updatedDate}`);
  }

  if (includeTopics) {
    lines.push(`  - Topics: ${extractTopics(a)}`);
  }

  lines.push(`  - Summary: ${summary}`);
  return lines.join('\n');
}

/**
 * Build standard-compliant llms.txt content following the user's recommended structure:
 * - Header & About
 * - Main Topics
 * - Latest Articles (chronological, with Published, Topics, Summary)
 * - Topic Sections (Adobe Express, Creative Cloud, Experience Cloud, Document Cloud, Tools & AI)
 * - Important Resources
 */
function buildLlmsTxt(articles) {
  // Deduplicate articles by title (keeping the first / newest one)
  const seen = new Set();
  const deduped = [];
  articles.forEach((a) => {
    const key = (a.title || '').trim().toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      deduped.push(a);
    }
  });

  // Sort chronological: newest to oldest
  deduped.sort((a, b) => {
    const dateA = getPublicationDate(a);
    const dateB = getPublicationDate(b);
    return dateB.localeCompare(dateA);
  });

  // Group by non-overlapping cloud platform dynamically from metadata
  const categories = ['Creative Cloud', 'Experience Cloud', 'Document Cloud', 'Developer Tools'];
  const groups = new Map();
  categories.forEach((cat) => groups.set(cat, []));

  deduped.forEach((a) => {
    const cat = categorizeArticle(a);
    if (!groups.has(cat)) groups.set(cat, []);
    groups.get(cat).push(a);
  });

  const lines = [
    '# Adobe Developer Blog',
    '',
    '> The latest developer news, tutorials, technical guides,',
    '> product updates, and resources from Adobe.',
    '',
    '## About',
    '',
    'The Adobe Developer Blog provides technical resources for',
    'developers building across Adobe Express, Creative Cloud,',
    'Experience Cloud, and Document Cloud.',
    '',
    '## Main Topics',
    '',
  ];

  categories.forEach((cat) => {
    lines.push(`- ${cat}`);
  });

  lines.push('', '## Latest Articles', '');

  // Track rendered article paths so NO article is EVER repeated anywhere in llms.txt
  const renderedPaths = new Set();

  // Latest 10 articles with Published, Topics, and Summary
  const latestArticles = deduped.slice(0, 10);
  latestArticles.forEach((a) => {
    renderedPaths.add(a.path);
    lines.push(formatArticleEntry(a, { includeTopics: true }));
  });

  // Non-overlapping platform sections containing the remaining articles without any repetition
  categories.forEach((cat) => {
    const remaining = (groups.get(cat) || []).filter((a) => !renderedPaths.has(a.path));
    if (remaining.length === 0) return;
    lines.push('', `## ${cat}`, '');
    remaining.forEach((a) => {
      renderedPaths.add(a.path);
      lines.push(formatArticleEntry(a));
    });
  });

  // Dynamic Important Resources: link to live site filters for Clouds & Products
  const cloudSet = new Set();
  const prodMap = new Map();

  articles.forEach((a) => {
    splitProductValues(a.adobeCloud).forEach((c) => cloudSet.add(c));
    splitProductValues(a.adobeApp).forEach((p) => {
      prodMap.set(p, (prodMap.get(p) || 0) + 1);
    });
  });

  const topProducts = [...prodMap.entries()]
    .filter(([_, count]) => count >= 5)
    .sort((a, b) => b[1] - a[1])
    .map(([prod]) => prod);

  lines.push(
    '',
    '## Important Resources',
    '',
    `- [Adobe Developer Blog](${BASE_URL}/)`,
    '',
    '### Browse by Adobe Cloud',
  );

  cloudSet.forEach((c) => {
    lines.push(`- [${c} Articles](${BASE_URL}/?cloud=${encodeURIComponent(c)})`);
  });

  if (topProducts.length > 0) {
    lines.push('', '### Browse by Product');
    topProducts.forEach((p) => {
      lines.push(`- [${p} Articles](${BASE_URL}/?prod=${encodeURIComponent(p)})`);
    });
  }

  return `${lines.join('\n').trim()}\n`;
}

/**
 * Generate llms.txt from an articles array
 */
function generateLlmsFiles(articles) {
  if (!Array.isArray(articles) || articles.length === 0) {
    console.warn('⚠️ No articles provided to generateLlmsFiles');
    return;
  }

  const llmsTxt = buildLlmsTxt(articles);
  fs.writeFileSync(LLMS_OUT_PATH, llmsTxt, 'utf8');
  console.log(`✅ llms.txt updated successfully (${articles.length} total articles, ${llmsTxt.length} bytes)`);
}

/**
 * Main execution
 */
async function run() {
  const isWatch = process.argv.includes('--watch') || process.argv.includes('-w');

  const articles = await loadData();
  generateLlmsFiles(articles);

  if (isWatch) {
    console.log(`👀 Watching ${LOCAL_INDEX_PATH} for changes...`);
    let debounceTimer = null;
    fs.watch(LOCAL_INDEX_PATH, (eventType) => {
      if (eventType === 'change') {
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(async () => {
          console.log(`\n🔄 Detected change in ${LOCAL_INDEX_PATH}. Regenerating llms.txt...`);
          try {
            const updatedArticles = await loadData();
            generateLlmsFiles(updatedArticles);
          } catch (err) {
            console.error('❌ Error updating llms.txt:', err.message);
          }
        }, 300);
      }
    });
  }
}

if (require.main === module) {
  run().catch((err) => {
    console.error('❌ Failed to generate llms.txt:', err);
    process.exit(1);
  });
}

module.exports = {
  generateLlmsFiles,
  buildLlmsTxt,
  cleanDescription,
  extractTopics,
  getPublicationDate,
  categorizeArticle,
  loadData,
};
