/*global UIkit, Vue */

(() => {
  const notification = (config) =>
    UIkit.notification({
      pos: "top-right",
      timeout: 5000,
      ...config,
    });

  const alert = (message) =>
    notification({
      message,
      status: "danger",
    });

  const info = (message) =>
    notification({
      message,
      status: "success",
    });

  const fetchJson = (...args) =>
    fetch(...args)
      .then((res) =>
        res.ok
          ? res.status !== 204
            ? res.json()
            : null
          : res.text().then((text) => {
              throw new Error(text);
            })
      )
      .catch((err) => {
        alert(err.message);
      });

  new Vue({
    el: "#app",
    data: {
      desc: "",
      activeTimers: [],
      oldTimers: [],
      ws: null,
    },
    methods: {

      createTimer() {
        const description = this.desc;
        this.desc = "";
        fetchJson("/api/timers", {
          method: "post",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ description }),
        }).then(({ id }) => {
          info(`Created new timer "${description}" [${id}]`);
         // this.fetchActiveTimers();

        });
      },
      stopTimer(id) {
        fetchJson(`/api/timers/${id}/stop`, {
          method: "post",
        }).then(() => {
          info(`Stopped the timer [${id}]`);
          //this.fetchActiveTimers();
          //this.fetchOldTimers();

        });
      },
      formatTime(ts) {
        return new Date(ts).toTimeString().split(" ")[0];
      },
      formatDuration(d) {
        d = Math.floor(d / 1000);
        const s = d % 60;
        d = Math.floor(d / 60);
        const m = d % 60;
        const h = Math.floor(d / 60);
        return [h > 0 ? h : null, m, s]
          .filter((x) => x !== null)
          .map((x) => (x < 10 ? "0" : "") + x)
          .join(":");
      },
      handleWebSocketMessage(event) {
        const message = JSON.parse(event.data);
        if (message.type === "all_timers") {
          const timers = message.data;
          this.activeTimers = timers.filter(t => t.isActive);
          this.oldTimers = timers.filter(t => !t.isActive);
        } else if (message.type === "active_timers") {
          this.activeTimers = message.data;
        }
      },
    },
    created() {
      // Подключаемся к WebSocket, если есть sessionId
      if (window.SESSION_ID) {
        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const wsUrl = `${protocol}//${window.location.host}/?sessionId=${window.SESSION_ID}`;
        this.ws = new WebSocket(wsUrl);

        this.ws.onopen = () => {
          console.log('WebSocket connected');
        };

        this.ws.onmessage = this.handleWebSocketMessage;

        this.ws.onerror = (err) => {
          console.error('WebSocket error', err);
          alert('WebSocket connection error');
        };

        this.ws.onclose = () => {
          console.log('WebSocket closed');
        };
      } else {
        console.log('Not logged in — WebSocket not connected');
      }
    },
  });
})();
