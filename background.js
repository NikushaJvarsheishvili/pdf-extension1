const VIEWER_PATH = "viewer/viewer.html";

function isPdfUrl(url) {
  try {
    const clean = url.split("#")[0].split("?")[0].toLowerCase();
    return clean.endsWith(".pdf");
  } catch {
    return false;
  }
}

function isOurViewer(url) {
  return url.startsWith(chrome.runtime.getURL(VIEWER_PATH));
}

chrome.webNavigation.onBeforeNavigate.addListener((details) => {
  if (details.frameId !== 0) return;

  const url = details.url;
  if (!isPdfUrl(url) || isOurViewer(url)) return;

  const viewerUrl =
    chrome.runtime.getURL(VIEWER_PATH) + "?file=" + encodeURIComponent(url);

  chrome.tabs.update(details.tabId, { url: viewerUrl });
});
