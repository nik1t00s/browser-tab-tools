const ui = Object.fromEntries(
  ["restore", "start", "save", "progress", "status", "errors"].map(id => [id, document.getElementById(id)])
);
let collected = [];
let total = 0;

function vacancyId(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || !/(^|\.)hh\.ru$/i.test(parsed.hostname)) return null;
    return parsed.pathname.match(/^\/vacancy\/(\d+)\/?$/)?.[1] ?? null;
  } catch {
    return null;
  }
}

// executeScript serializes this function. All DOM extraction stays inside it.
function readVacancy(expectedId) {
  if (location.pathname.match(/^\/vacancy\/(\d+)\/?$/)?.[1] !== expectedId) return null;

  const clean = text => (text ?? "").replace(/\r/g, "").replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]*\n(?:[ \t]*\n)*/g, "\n\n").trim();
  const read = node => clean(node?.innerText || node?.textContent);
  function pick(...selectors) {
    for (const selector of selectors) {
      const value = read(document.querySelector(selector));
      if (value) return value;
    }
    return "";
  }

  let job;
  function findPosting(value) {
    if (!value || typeof value !== "object") return null;
    if (Array.isArray(value)) return value.map(findPosting).find(Boolean);
    if ([value["@type"]].flat().some(type => typeof type === "string" && /(^|[/#])JobPosting$/.test(type))) {
      return value;
    }
    return findPosting(value["@graph"]);
  }
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      job = findPosting(JSON.parse(script.textContent));
      if (job) break;
    } catch {
      // Unrelated or malformed structured data.
    }
  }

  function descriptionFromJson(html) {
    if (typeof html !== "string") return "";
    const parsed = new DOMParser().parseFromString(html, "text/html");
    for (const node of parsed.querySelectorAll("script, style")) node.remove();
    for (const node of parsed.querySelectorAll("p, div, li, h1, h2, h3, h4, br")) {
      node.after(parsed.createTextNode("\n"));
    }
    return read(parsed.body);
  }

  const archive = pick('[data-qa="vacancy-archive-info"]', '[data-qa="vacancy-view-archive-info"]');
  const archiveText = [...document.querySelectorAll("h1, h2, h3, main p")].map(read).find(
    text => text.length < 250 && /вакансия (?:находится в архиве|в архиве|архивирована)|работодатель уже наш[её]л/i.test(text)
  );
  const title = pick('[data-qa="vacancy-title"]') || clean(job?.title)
    || ((archive || archiveText) ? pick("main h1", "h1") : "");
  const employer = pick('[data-qa="vacancy-company-name"]', 'a[data-qa="vacancy-company-name-link"]')
    || clean(job?.hiringOrganization?.name);
  const description = pick('[data-qa="vacancy-description"]', '[data-qa="vacancy-view-description"]')
    || descriptionFromJson(job?.description);
  const salary = pick('[data-qa="vacancy-salary"]', '[data-qa="vacancy-view-salary"]',
    '[data-qa="vacancy-salary-compensation-type-net"]', '[data-qa="vacancy-salary-compensation-type-gross"]');
  const experience = pick('[data-qa="vacancy-experience"]', '[data-qa="vacancy-view-experience"]');
  const conditionNodes = [...document.querySelectorAll([
    '[data-qa="vacancy-view-employment-mode"]', '[data-qa="vacancy-view-employment"]',
    '[data-qa="vacancy-view-work-schedule"]', '[data-qa="vacancy-view-work-format"]',
    '[data-qa="vacancy-view-working-hours"]', '[data-qa="vacancy-view-location"]',
    '[data-qa="vacancy-view-contract-type"]', '[data-qa="vacancy-view-conditions"]'
  ].join(","))];
  const header = document.querySelector('[data-qa="vacancy-view-top"]');
  const extraConditions = read(header).split("\n").map(line => line.trim()).filter(
    line => /^(?:график|формат работы|рабочие часы|оформление|занятость|режим работы)\s*:/i.test(line)
      || /^(?:полная|частичная) занятость$/i.test(line)
  );
  const conditions = [...new Set([...conditionNodes.map(read), ...extraConditions].filter(Boolean))].join("\n");

  return { title, employer, description, salary, experience, conditions, archive: archive || archiveText || "" };
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const complete = record => Boolean(record?.title && record.employer && record.description);

async function readTab(tab, id, restore, signal) {
  signal.throwIfAborted();
  if (tab.discarded) {
    if (!restore) throw new Error("Вкладка выгружена из памяти. Разрешите её загрузить или откройте вручную.");
    await chrome.tabs.reload(tab.id);
  }

  let result;
  let lastError;
  for (const delay of [0, 250, 500, 1000, 2000, 4000]) {
    if (delay) await pause(delay);
    signal.throwIfAborted();
    const current = await chrome.tabs.get(tab.id);
    signal.throwIfAborted();
    if (vacancyId(current.pendingUrl || current.url) !== id) {
      throw new Error("Адрес вкладки изменился или страница перенаправила запрос.");
    }
    if (current.discarded || current.status === "loading") continue;
    try {
      const [injection] = await chrome.scripting.executeScript({
        target: { tabId: tab.id }, func: readVacancy, args: [id]
      });
      signal.throwIfAborted();
      result = injection?.result ?? result;
      if (complete(result) || result?.archive) return result;
    } catch (error) {
      signal.throwIfAborted();
      lastError = error;
    }
    if (!tab.discarded && delay >= 1000) break;
  }

  if (result?.title || result?.description || result?.employer) return result;
  throw new Error(lastError ? "Браузер не предоставил доступ к содержимому вкладки." :
    "Карточка не прочиталась. Проверьте, загрузилась ли страница HH.");
}

async function collectVacancy(id, tabs, restore, signal) {
  let best;
  let error;
  const ordered = [...tabs].sort((a, b) => Number(Boolean(a.discarded)) - Number(Boolean(b.discarded)));
  for (const tab of ordered) {
    try {
      const record = await readTab(tab, id, restore, signal);
      if (complete(record) && !record.archive) return record;
      if (!best || (complete(record) && !complete(best)) || (record.description && !best.description)) {
        best = record;
      }
    } catch (cause) {
      signal.throwIfAborted();
      error = cause.message;
    }
  }
  if (!best) return { error: error || "Карточка недоступна." };
  if (!complete(best) && !best.archive) {
    const missing = [["title", "название"], ["employer", "работодатель"], ["description", "описание"]]
      .filter(([key]) => !best[key]).map(([, label]) => label);
    best.error = "В карточке не удалось прочитать: " + missing.join(", ") + ".";
  }
  return best;
}

async function withDeadline(run, milliseconds, message) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(message);
      reject(error);
      controller.abort(error);
    }, milliseconds);
  });
  try {
    return await Promise.race([run(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function formatExport(records, total = records.length) {
  return [
    "Вакансии HeadHunter",
    "Собрано: " + new Date().toISOString(),
    "Карточек: " + records.length,
    records.length < total ? "Частичная выгрузка: обработано " + records.length + " из " + total : null,
    ...records.map(({ id, record }, index) => [
      "============================================================",
      "№ " + (index + 1),
      "Ссылка: https://hh.ru/vacancy/" + id,
      "Вакансия: " + (record.title || "не прочитано"),
      "Работодатель: " + (record.employer || "не прочитано"),
      "Зарплата в шапке: " + (record.salary || "не извлечена"),
      "Опыт в шапке: " + (record.experience || "не извлечён"),
      record.conditions && "Условия из карточки:\n" + record.conditions,
      record.archive && "Статус на HH: " + record.archive,
      record.error && "Сбой чтения: " + record.error,
      record.description && "Описание вакансии:\n" + record.description
    ].filter(Boolean).join("\n"))
  ].filter(Boolean).join("\n\n") + "\n";
}

function download() {
  const records = collected.filter(Boolean);
  if (!records.length) return;
  const text = formatExport(records, total);
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  const suffix = records.length < total ? "-partial" : "";
  link.download = "hh-vacancies-" + new Date().toISOString().slice(0, 10) + suffix + ".txt";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function resetExport() {
  collected = [];
  total = 0;
  ui.save.disabled = true;
  ui.save.textContent = "Скачать TXT";
  ui.errors.replaceChildren();
  ui.errors.hidden = true;
  ui.progress.value = 0;
  ui.progress.max = 1;
  ui.progress.hidden = true;
  ui.status.textContent = "";
}

async function start() {
  ui.start.disabled = ui.restore.disabled = true;
  updateClearButton();
  resetExport();
  ui.save.textContent = "Скачать собранное";
  ui.status.textContent = "Ищу вкладки HH…";
  const restore = ui.restore.checked;

  try {
    const tabs = await withDeadline(
      () => chrome.tabs.query({ url: ["https://hh.ru/*", "https://*.hh.ru/*"] }),
      10_000, "Opera не вернула список вкладок за 10 секунд. Запустите сбор ещё раз."
    );
    const groups = new Map();
    for (const tab of tabs) {
      const id = vacancyId(tab.pendingUrl || tab.url);
      if (!id) continue;
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(tab);
    }
    const entries = [...groups];
    if (!entries.length) {
      ui.status.textContent = "Откройте хотя бы одну карточку вакансии HH в Opera и запустите сбор снова.";
      return;
    }

    let next = 0;
    let done = 0;
    total = entries.length;
    const records = collected = Array(total);
    ui.progress.max = entries.length;
    ui.progress.value = 0;
    ui.progress.hidden = false;
    ui.status.textContent = "Обработано 0 из " + entries.length;
    async function worker() {
      while (next < entries.length) {
        const index = next++;
        const [id, tabs] = entries[index];
        let record;
        try {
          record = await withDeadline(signal => collectVacancy(id, tabs, restore, signal),
            12_000, "Opera не вернула содержимое за 12 секунд. Откройте карточку вручную и повторите сбор.");
        } catch (error) {
          record = { error: error.message };
        }
        records[index] = { id, record };
        ui.save.disabled = false;
        ui.progress.value = ++done;
        ui.status.textContent = "Обработано " + done + " из " + entries.length;
      }
    }
    await Promise.all(Array.from({ length: Math.min(3, entries.length) }, worker));
    ui.save.textContent = "Скачать TXT";

    const failed = records.filter(({ record }) => record.error);
    const archived = records.filter(({ record }) => record.archive).length;
    const good = records.filter(({ record }) => complete(record)).length;
    ui.status.textContent = "Карточек с названием, работодателем и описанием: " + good + " из " + records.length
      + ". Архивных: " + archived + ". Сбои чтения: " + failed.length + ".";
    for (const { id, record } of failed) {
      const item = document.createElement("li");
      const link = document.createElement("a");
      link.href = "https://hh.ru/vacancy/" + id;
      link.target = "_blank";
      link.rel = "noopener";
      link.textContent = record.title || "Вакансия " + id;
      item.append(link, " — " + record.error);
      ui.errors.append(item);
    }
    ui.errors.hidden = !failed.length;
  } catch (error) {
    ui.status.textContent = "Не удалось собрать вакансии: " + error.message;
  } finally {
    ui.start.disabled = ui.restore.disabled = false;
    updateClearButton();
  }
}

ui.start.addEventListener("click", start);
ui.save.addEventListener("click", download);

