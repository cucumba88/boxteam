// Relays YouTube's player messages between the app window and the player.
const player = document.querySelector("iframe");
addEventListener("message", (event) => {
  if (event.source === player.contentWindow) {
    parent.postMessage(event.data, "*");
  } else if (event.source === parent) {
    player.contentWindow.postMessage(event.data, "https://www.youtube-nocookie.com");
  }
});
