document.querySelector("#open").addEventListener("click", async () => {
  try {
    const [active] = await chrome.tabs.query({active: true, currentWindow: true});
    if (!active || active.incognito) throw new Error("Открой обычное окно с нужными вкладками.");
    await chrome.tabs.create({
      windowId: active.windowId,
      url: chrome.runtime.getURL("export.html") + "?window=" + active.windowId,
    });
    window.close();
  } catch (error) {
    document.querySelector("#error").textContent = error.message;
  }
});
