"use strict";

function reviewUrl(raw) {
  try {
    const url = new URL(raw);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return null;

    const hh = url.pathname.match(/^\/vacancy\/(\d+)\/?$/);
    if (hh && /(^|\.)hh\.ru$/i.test(url.hostname)) {
      return { key: "hh:" + hh[1], url: url.href };
    }

    const original = url.href;
    const rawParams = url.search.slice(1).split("&");
    const keptParams = rawParams.filter(param => {
      const name = new URLSearchParams(param).keys().next().value ?? "";
      return !/^(?:utm_[a-z0-9_]+|gclid|fbclid|yclid)$/i.test(name);
    });
    if (keptParams.length !== rawParams.length) url.search = keptParams.join("&");
    url.pathname = url.pathname.replace(/\/$/, "") || "/";
    return { key: url.href, url: original };
  } catch {
    return null;
  }
}

function parseReview(text) {
  const entries = new Map();
  const lines = text.split(/\r?\n/).map(line => line.trim());
  const tableStart = lines.findIndex(line => /^\|\s*№\s*\|\s*Вакансия\s*\|\s*Работодатель\s*\|\s*Решение\s*\|/.test(line));
  const kinds = new Map([
    ["НЕТ", "reject"], ["❌ НЕТ", "reject"],
    ["ДА", "yes"], ["✅ ДА", "yes"],
    ["ВОЗМОЖНО", "maybe"], ["⚠ ВОЗМОЖНО", "maybe"],
    ["МОЖНО РАССМОТРЕТЬ", "maybe"], ["⚠ МОЖНО РАССМОТРЕТЬ", "maybe"],
    ["—", "missing"], ["", "missing"],
  ]);
  function add(raw, kind, lineNumber, details = {}) {
    const target = reviewUrl(raw);
    if (!target || !kind) throw new Error("Проверьте ссылку и решение в строке " + lineNumber + ".");
    const existing = entries.get(target.key);
    if (existing && existing.kind !== kind) {
      throw new Error("В строке " + lineNumber + " указано другое решение для той же ссылки.");
    }
    if (!existing) entries.set(target.key, { id: target.key, url: target.url, kind, ...details });
  }

  if (tableStart >= 0) {
    for (let index = tableStart + 1; index < lines.length && lines[index].startsWith("|"); index++) {
      const cells = lines[index].slice(1, -1).split(/(?<!\\)\|/).map(cell => cell.trim());
      if (!/^\d+$/.test(cells[0])) continue;
      const link = cells[1]?.match(/^\[(.*)\]\((https?:\/\/\S+)\)$/i);
      const decision = cells[3]?.replace(/[\uFE0E\uFE0F]/g, "");
      add(link?.[2], kinds.get(decision), index + 1, {
        title: link?.[1].replace(/\\\|/g, "|"),
        employer: cells[2]?.replace(/\\\|/g, "|"),
        reason: cells[6]?.replace(/\\\|/g, "|"),
      });
    }
  } else {
    for (const [index, line] of lines.entries()) {
      if (!line) continue;
      if (!/^https?:\/\/\S+$/i.test(line)) {
        throw new Error("В строке " + (index + 1) + " ожидается один полный URL.");
      }
      add(line, "reject", index + 1);
    }
  }
  if (!entries.size) throw new Error("В файле нет ссылок на вакансии.");
  return entries;
}

function currentVacancy(tab) {
  if (tab.incognito) return null;
  const key = reviewUrl(tab.url)?.key;
  return key && (!tab.pendingUrl || reviewUrl(tab.pendingUrl)?.key === key) ? key : null;
}
