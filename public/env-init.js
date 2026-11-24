(function() {
  // AI Studio Environment: HMR is disabled, stub WebSocket with clean ES6 class to prevent connection failures
  if (typeof window !== 'undefined') {
    class DummyWebSocket extends EventTarget {
      constructor(url, protocols) {
        super();
        this.url = String(url || '');
        this.protocol = Array.isArray(protocols) ? (protocols[0] || '') : String(protocols || '');
        this.readyState = 3; // CLOSED
        this.bufferedAmount = 0;
        this.extensions = '';
        this.binaryType = 'blob';
        this.onopen = null;
        this.onclose = null;
        this.onerror = null;
        this.onmessage = null;
      }
      send() {}
      close() {}
    }
    DummyWebSocket.CONNECTING = 0;
    DummyWebSocket.OPEN = 1;
    DummyWebSocket.CLOSING = 2;
    DummyWebSocket.CLOSED = 3;
    window.WebSocket = DummyWebSocket;

    // Suppress cross-origin/HMR "Script error." in iframe without breaking standard event dispatch
    window.addEventListener('error', function(e) {
      const msg = String((e && e.message) || '');
      if (!msg || msg === 'Script error.' || msg.includes('Script error') || msg.includes('WebSocket') || (!(e && e.filename) && !(e && e.lineno))) {
        if (e && e.stopImmediatePropagation) e.stopImmediatePropagation();
        if (e && e.preventDefault) e.preventDefault();
        return true;
      }
    }, true);

    window.addEventListener('unhandledrejection', function(e) {
      const reason = String((e && e.reason && e.reason.message) || (e && e.reason) || '');
      if (reason === 'Script error.' || reason.includes('Script error') || reason.includes('WebSocket')) {
        if (e && e.stopImmediatePropagation) e.stopImmediatePropagation();
        if (e && e.preventDefault) e.preventDefault();
        return true;
      }
    }, true);

    const _origOnError = window.onerror;
    window.onerror = function(msg, url, lineNo, colNo, error) {
      const s = String(msg || '');
      if (s === 'Script error.' || s.includes('Script error') || (!url && !lineNo)) {
        return true;
      }
      if (typeof _origOnError === 'function') {
        return _origOnError(msg, url, lineNo, colNo, error);
      }
      return false;
    };
  }
})();
