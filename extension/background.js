// Each tab gets its own side panel: a panel opened on one PR keeps that PR's
// interview, and another tab opens a separate panel for its own PR. Two
// interviews in two tabs never see each other.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => {});
// No panel by default: only tabs where you clicked the toolbar button have one.
chrome.sidePanel.setOptions({ enabled: false }).catch(() => {});

chrome.action.onClicked.addListener((tab) => {
  // Not awaited: open() must run inside the click's user gesture.
  chrome.sidePanel.setOptions({ tabId: tab.id, path: `sidepanel.html?tab=${tab.id}`, enabled: true });
  chrome.sidePanel.open({ tabId: tab.id }).catch(() => {});
});
