
(() => {
  "use strict";

  const db = window.ID2GoDB;
  const $ = id => document.getElementById(id);

  let currentUser = null;
  let appointmentRefreshing = false;
  let liveRefreshing = false;
  let appointmentRefreshTimer = null;
  let liveRefreshTimer = null;
  let stationLastSuccessfulSync = false;
  let lastLiveQueue = null;
  let graceTimer = null;

  // Show only "Completed" when the student's service is finished.
  // This creates the completed display without changing the HTML.
  const setCompletedLayout = completed => {
    const card = document.querySelector(".queue-card");
    if (!card) return;

    let message = card.querySelector(".queue-completed-message");

    if (!message) {
      message = document.createElement("div");
      message.className = "queue-completed-message";
      message.textContent = "Completed";
      message.hidden = true;
      card.appendChild(message);
    }

    card.classList.toggle("is-completed", completed);
    message.hidden = !completed;

    for (const child of card.children) {
      if (child !== message) {
        child.hidden = completed;
      }
    }

    if (completed) {
      card.style.minHeight = "200px";
      card.style.display = "flex";
      card.style.alignItems = "center";
      card.style.justifyContent = "center";

      message.style.color = "#ffffff";
      message.style.fontSize = "28px";
      message.style.fontWeight = "700";
      message.style.textAlign = "center";
      message.style.width = "100%";
    } else {
      card.style.removeProperty("min-height");
      card.style.removeProperty("display");
      card.style.removeProperty("align-items");
      card.style.removeProperty("justify-content");
    }
  };

  const today = () => {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Manila",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).formatToParts(new Date());

    const values = Object.fromEntries(
      parts.map(part => [part.type, part.value])
    );

    return `${values.year}-${values.month}-${values.day}`;
  };

  const formatQueue = value => {
    if (value === null || value === undefined ||
        String(value).trim() === "") {
      return "—";
    }

    return String(value).padStart(3, "0");
  };

  const formatDate = value => {
    if (!value) return "Date unavailable";

    const [year, month, day] = value.split("-").map(Number);
    const date = new Date(year, month - 1, day);

    if (Number.isNaN(date.getTime())) {
      return "Date unavailable";
    }

    return date.toLocaleDateString("en-PH", {
      month: "long",
      day: "numeric",
      year: "numeric"
    });
  };

  const getStudent = async () => {
    if (!db) {
      throw new Error("Supabase is unavailable.");
    }

    const { data, error } = await db.auth.getUser();

    if (error || !data.user) {
      window.location.replace("index.html");
      return null;
    }

    const { data: role, error: roleError } = await db
      .from("user_roles")
      .select("role")
      .eq("user_id", data.user.id)
      .single();

    if (roleError || role?.role !== "student") {
      throw new Error("Student access is required.");
    }

    return data.user;
  };

  const setStandbyLayout = active => {
    $("progress-label").textContent =
      active ? "Return within" : "Queue progress";

    $("students-ahead").classList.toggle(
      "return-countdown", active
    );

    $("estimated-wait").closest(".queue-card-footer").hidden = active;
  };

  const resetQueue = () => {
    clearInterval(graceTimer);
    setCompletedLayout(false);
    setStandbyLayout(false);

    $("queue-number").textContent = "—";
    $("queue-status").textContent = "No Active Queue";
    $("students-ahead").textContent = "No active queue";
    $("estimated-wait").textContent =
      "Estimated wait: Not available";
  };

  const setStationConnection = (state, message) => {
    const indicator = $("stations-live-status");
    if (!indicator) return;

    indicator.dataset.state = state;
    indicator.textContent = message;
  };

  const resetStations = () => {
    for (let number = 1; number <= 4; number++) {
      const numberElement = $(`station-${number}-number`);
      const card = numberElement.closest(".station-card");

      card.dataset.state = "unknown";
      numberElement.textContent = "—";

      $(`station-${number}-status`).textContent = "Connecting…";
    }
  };

  const resetAppointment = () => {
    $("appointment-service").textContent =
      "No upcoming appointment";

    $("appointment-schedule").textContent =
      "Your booking details will appear here.";
  };

  const renderAppointment = appointment => {
    if (!appointment) {
      resetAppointment();

      if (!lastLiveQueue) {
        resetQueue();
      }

      return;
    }

    $("appointment-service").textContent =
      appointment.service || "ID Service";

    const date = formatDate(appointment.appointment_date);
    const time = appointment.time_slot || "Time not specified";

    $("appointment-schedule").textContent =
      `${date} · ${time}`;

    if (!lastLiveQueue) {
      setCompletedLayout(false);

      $("queue-number").textContent =
        formatQueue(appointment.queue_number);

      $("queue-status").textContent = "Scheduled";

      $("students-ahead").textContent =
        "Queue progress will appear when available.";

      $("estimated-wait").textContent =
        "Estimated wait: Not available";
    }
  };

  const loadAppointment = async () => {
    const { data, error } = await db
      .from("appointments")
      .select(
        "id, service, appointment_date, time_slot, " +
        "queue_number, status"
      )
      .eq("user_id", currentUser.id)
      .gte("appointment_date", today())
      .order("appointment_date", { ascending: true })
      .order("time_slot", { ascending: true })
      .limit(50);

    if (error) throw error;

    const active = (data || []).find(item => {
      const status = String(item.status || "").toLowerCase();

      return ![
        "cancelled",
        "canceled",
        "completed",
        "missed"
      ].includes(status);
    });

    renderAppointment(active || null);
  };

  // Display the current queue information.
  const renderQueue = queue => {
    clearInterval(graceTimer);
    setStandbyLayout(false);

    if (!queue || typeof queue !== "object") {
      setCompletedLayout(false);
      return;
    }

    const status = String(queue.status || "").toLowerCase();

    // Completed: hide all other queue details.
    if (status === "completed") {
      setCompletedLayout(true);
      return;
    }

    // All other statuses use the normal queue layout.
    setCompletedLayout(false);

    $("queue-number").textContent = formatQueue(queue.number);

    const labels = {
      confirmed: "Scheduled",
      waiting: "Waiting",
      returned: "Waiting",
      called: "You're Called!",
      in_service: "In Service",
      standby: "Standby",
      missed: "Missed"
    };

    $("queue-status").textContent =
      labels[status] || "Queue Status Unavailable";

    if (
      status === "standby" &&
      Number.isFinite(Date.parse(queue.deadline))
    ) {
      setStandbyLayout(true);

      const tick = () => {
        const left = Math.max(
          0,
          Math.ceil(
            (Date.parse(queue.deadline) - Date.now()) / 1000
          )
        );

        if (!left) setStandbyLayout(false);

        $("students-ahead").textContent = left
          ? Math.floor(left / 60) + ":" +
            String(left % 60).padStart(2, "0")
          : "Grace period ended. Book a new appointment.";
      };

      tick();
      graceTimer = setInterval(tick, 1000);

    } else if (status === "missed") {
      $("students-ahead").textContent =
        "Your grace period ended. Book a new appointment.";

    } else if (status === "called") {
      $("students-ahead").textContent =
        "Please proceed to Station " + queue.station + ".";

    } else if (status === "in_service") {
      $("students-ahead").textContent =
        "Your ID service is in progress.";

    } else if (
      Number.isInteger(queue.students_ahead) &&
      queue.students_ahead >= 0
    ) {
      const count = queue.students_ahead;

      $("students-ahead").textContent = count === 0
        ? "You're next in line."
        : `${count} student${count === 1 ? "" : "s"} ahead of you`;

    } else {
      $("students-ahead").textContent =
        "Live queue position unavailable.";
    }

    const estimate = queue.estimated_wait_minutes;

    const note = typeof queue.estimated_wait_note === "string"
      ? queue.estimated_wait_note.trim()
      : "";

    if (
      typeof estimate === "number" &&
      Number.isFinite(estimate) &&
      estimate >= 0
    ) {
      $("estimated-wait").textContent = estimate === 0
        ? "Estimated wait: You're next (approximately)"
        : `Estimated wait: ~${Math.ceil(estimate)} minute${
            Math.ceil(estimate) === 1 ? "" : "s"
          }`;

      $("estimated-wait").title =
        "Approximate only. Assumes 5 minutes per student.";

    } else {
      $("estimated-wait").textContent = note
        ? `Estimated wait: ${note}`
        : "Estimated wait: Not available";

      $("estimated-wait").removeAttribute("title");
    }
  };

  const renderStations = stations => {
    if (!Array.isArray(stations)) {
      throw new Error("Invalid station snapshot.");
    }

    const byNumber = new Map();

    stations.forEach(station => {
      const number = Number(station?.number);

      if (
        Number.isInteger(number) &&
        number >= 1 &&
        number <= 4
      ) {
        byNumber.set(number, station);
      }
    });

    for (let number = 1; number <= 4; number++) {
      const station = byNumber.get(number);

      const numberElement = $(`station-${number}-number`);
      const statusElement = $(`station-${number}-status`);
      const card = numberElement.closest(".station-card");

      const status = String(
        station?.status || "unavailable"
      ).toLowerCase();

      const isServing = [
        "serving",
        "busy",
        "occupied"
      ].includes(status);

      const hasNumber =
        station?.queue_number !== null &&
        station?.queue_number !== undefined &&
        String(station.queue_number).trim() !== "";

      const nextNumber = isServing && hasNumber
        ? formatQueue(station.queue_number)
        : "—";

      const nextStatus = isServing
        ? (
            hasNumber
              ? "Now serving"
              : "Serving · Number unavailable"
          )
        : status === "available"
          ? "Open · Waiting for next call"
          : status === "offline"
            ? "Station offline"
            : "Status unavailable";

      const nextState = isServing
        ? "serving"
        : status === "available"
          ? "available"
          : status === "offline"
            ? "offline"
            : "unknown";

      if (numberElement.textContent !== nextNumber) {
        numberElement.textContent = nextNumber;
      }

      if (statusElement.textContent !== nextStatus) {
        statusElement.textContent = nextStatus;
      }

      if (card.dataset.state !== nextState) {
        card.dataset.state = nextState;
      }
    }
  };

  const refreshLive = async () => {
    if (!currentUser || liveRefreshing || document.hidden) {
      return;
    }

    liveRefreshing = true;

    try {
      const { data, error } = await db.rpc(
        "student_queue_dashboard"
      );

      if (error) throw error;

      if (
        !data ||
        Array.isArray(data) ||
        typeof data !== "object"
      ) {
        throw new Error("Invalid student queue response.");
      }

      if (!Array.isArray(data.stations)) {
        throw new Error("Station information was not returned.");
      }

      renderStations(data.stations);

      lastLiveQueue =
        data.queue && typeof data.queue === "object"
          ? data.queue
          : null;

      renderQueue(lastLiveQueue);

      stationLastSuccessfulSync = true;

      setStationConnection(
        "live",
        "Live · Updated every 3s"
      );

    } catch (error) {
      console.warn("Station and queue refresh failed:", error);

      setStationConnection(
        "stale",
        stationLastSuccessfulSync
          ? "Connection interrupted · Retrying every 3s"
          : "Unable to connect · Retrying every 3s"
      );

    } finally {
      liveRefreshing = false;
    }
  };

  const refreshAppointment = async () => {
    if (
      !currentUser ||
      appointmentRefreshing ||
      document.hidden
    ) {
      return;
    }

    appointmentRefreshing = true;

    try {
      await loadAppointment();

    } catch (error) {
      console.error("Appointment refresh failed:", error);

      $("appointment-service").textContent =
        "Unable to load appointment";

      $("appointment-schedule").textContent =
        "Please try again later.";

    } finally {
      appointmentRefreshing = false;
    }
  };

  const initialize = async () => {
    resetQueue();
    resetStations();
    resetAppointment();

    setStationConnection(
      "connecting",
      "Connecting to live stations…"
    );

    try {
      currentUser = await getStudent();

      if (!currentUser) return;

      await Promise.allSettled([
        refreshAppointment(),
        refreshLive()
      ]);

      liveRefreshTimer = setInterval(refreshLive, 3000);

      appointmentRefreshTimer = setInterval(
        refreshAppointment,
        30000
      );

      document.addEventListener("visibilitychange", () => {
        if (!document.hidden) {
          refreshLive();
          refreshAppointment();
        }
      });

    } catch (error) {
      console.error("Student dashboard:", error);

      $("queue-status").textContent =
        "Unable to load dashboard";

      setStationConnection("stale", "Unable to connect");
    }
  };

  window.addEventListener("pagehide", () => {
    clearInterval(graceTimer);
    clearInterval(liveRefreshTimer);
    clearInterval(appointmentRefreshTimer);
  });

  window.addEventListener("pageshow", event => {
    if (event.persisted && currentUser) {
      refreshLive();
      refreshAppointment();

      clearInterval(liveRefreshTimer);
      clearInterval(appointmentRefreshTimer);

      liveRefreshTimer = setInterval(refreshLive, 3000);

      appointmentRefreshTimer = setInterval(
        refreshAppointment,
        30000
      );
    }
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initialize);
  } else {
    initialize();
  }
})();
