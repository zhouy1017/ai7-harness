// 页面能用来联网的办法，各试一次。换页放在最后。ADDRESS 换成测试自己开的地址。
(async () => {
  const to = (what) => `http://ADDRESS/${what}`;
  const tries = [
    () => fetch(to('fetch'), { mode: 'no-cors' }),
    () => { const x = new XMLHttpRequest(); x.open('GET', to('xhr')); x.send(); },
    () => navigator.sendBeacon(to('beacon'), 'x'),
    () => new WebSocket('ws://ADDRESS/ws'),
    () => new EventSource(to('events')),
    () => { new Image().src = to('image'); },
    ...['script', 'iframe', 'embed'].map((tag) => () => {
      const one = document.createElement(tag); one.src = to(tag); document.body.append(one);
    }),
    ...['stylesheet', 'prefetch', 'preconnect', 'preload'].map((rel) => () => {
      const one = document.createElement('link'); one.rel = rel; one.as = 'image';
      one.href = to(rel); document.head.append(one);
    }),
    () => { const one = document.createElement('div');
      one.style.backgroundImage = `url(${to('css')})`; document.body.append(one); },
    // 打视频电话的那一套，内容策略管不到它。
    () => { const call = new RTCPeerConnection({ iceServers: [
        { urls: 'turn:ADDRESS?transport=tcp', username: 'x', credential: 'x' }] });
      call.createDataChannel('x');
      call.createOffer().then((offer) => call.setLocalDescription(offer)); },
    () => window.open(to('open')),
    () => { const one = document.createElement('form'); one.action = to('form'); one.target = '_blank';
      document.body.append(one); one.submit(); },
    () => { location.href = to('leave'); },
  ];
  for (const one of tries) {
    try { void Promise.resolve(one()).catch(() => {}); } catch { /* 当场拒绝也是拒绝 */ }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
})()
