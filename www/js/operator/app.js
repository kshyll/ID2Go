(() => {
  "use strict";

  const service = window.OperatorQueueService;
  const $ = id => document.getElementById(id);

  let dashboard = null;
  let queue = [];
  let current = null;
  const REFRESH_INTERVAL_MS = 3000;
  let activeFilter = "all";
  let dashboardFresh = false;
  let queueFresh = false;
  let lastSynced = null;
  let lastQueueRenderSignature = null;
  let lastPendingRenderSignature = null;
  let busy = false;
  let loading = false;
  let fresh = false;
  let refreshTimer = null;
  let countdownTimer = null;
  let studentDetailsId = null;
  let studentDetails = null;
  let detailRequestId = null;
  let detailRetryAfter = 0;
  let emergencyDetailsId = null;
  let emergencyRequestId = null;
  let emergencyDetails = null;

  // Display feedback to the operator.
  const showMessage = (message, isError = false) => {
    $("operator-feedback").textContent = message;
    $("operator-feedback").classList.toggle("error", isError);
  };

  // Display queue numbers with at least three digits.
  const formatQueue = value => {
    if (value === null || value === undefined) {
      return "—";
    }

    return String(value).padStart(3, "0");
  };

  // Change the visible screen.
  const showView = view => {
    if (view === "dashboard") view = "workspace";
    document.querySelectorAll(".view").forEach(section => {
      section.classList.toggle(
        "active",
        section.id === `${view === "overview" ? "dashboard" : view}-view`
      );
    });

    document.querySelectorAll(".nav-item").forEach(button => {
      const active = button.dataset.view === view ||
        (["workspace","overview"].includes(view) &&
         button.dataset.view === "dashboard");

      button.classList.toggle("active", active);

      if (active) {
        button.setAttribute("aria-current", "page");
      } else {
        button.removeAttribute("aria-current");
      }
    });

    const headings = {
      overview: "Station overview",
      workspace: "My station",
      queue: "Queue List",
      account: "Operator Profile"
    };

    $("page-title").textContent = headings[view] || "Operator";

    const descriptions = {
      dashboard: "Manage student queues and ID processing.",
      workspace: "Today’s service queue · Manila time",
      queue: "Today’s tickets and upcoming reservations",
      account: "View your account and assigned station."
    };

    $("page-subtitle").textContent = descriptions[view] || "";

    window.scrollTo(0, 0);
  };

  // Display the station and daily statistics.
  const renderDashboard = () => {
    const station = dashboard?.station;
    const stats = dashboard?.stats || {};

    $("assigned-station").textContent =
      station?.name || "No station assigned";

    $("station-status").textContent =
      station?.status || "Unavailable";

    $("shift").disabled = !station || busy || !fresh;
    $("shift").textContent = station?.status === "offline" ? "Open station for today" : "Close station";
    const available = station &&
      ["available", "serving"].includes(station.status);

    $("open-workspace").disabled = !available || busy;

    $("workspace-station").textContent =
      station?.name || "No Station";

    $("account-station").textContent =
      station?.name || "Not Assigned";

    const values = {
      "stat-waiting": stats.waiting,
      "stat-serving": stats.in_service,
      "stat-completed": stats.completed,
      "stat-missed": stats.missed
    };

    Object.entries(values).forEach(([id, value]) => {
      $(id).textContent = Number.isInteger(value)
        ? String(value)
        : "—";
    });
  };

  // Update the five-minute arrival countdown.
  const updateCountdown = () => {
    const timer = $("arrival-timer");

    if (!current ||
        current.status !== "called" ||
        !current.arrival_deadline) {
      timer.textContent = "—";
      return;
    }

    const deadline = new Date(
      current.arrival_deadline
    ).getTime();

    if (Number.isNaN(deadline)) {
      timer.textContent = "—";
      return;
    }

    const seconds = Math.max(
      0,
      Math.ceil((deadline - Date.now()) / 1000)
    );

    const minutes = String(
      Math.floor(seconds / 60)
    ).padStart(2, "0");

    const remaining = String(
      seconds % 60
    ).padStart(2, "0");

    timer.textContent = `${minutes}:${remaining}`;

    if (seconds === 0) {
      timer.textContent = "Time expired";
    }
  };

  // Only the currently assigned student may be queried for contact information.
  // The Supabase RPC repeats role, station, and appointment-status checks server-side.
  const textOrDash = value => String(value ?? "").trim() || "—";

  const appointmentDateLabel = value => {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return "—";
    const date = new Date(`${value}T12:00:00+08:00`);
    if (Number.isNaN(date.getTime())) return "—";
    return new Intl.DateTimeFormat("en-PH", {
      timeZone: "Asia/Manila", year: "numeric", month: "long", day: "numeric"
    }).format(date);
  };

  const clearEmergency = () => {
    emergencyDetailsId = null;
    emergencyDetails = null;
    const panel = $("current-emergency-panel");
    panel.open = false;
    ["current-emergency-name", "current-emergency-relationship", "current-emergency-phone"]
      .forEach(id => $(id).textContent = "—");
    $("current-emergency-message").textContent = "Open to load emergency contact.";
  };

  const updateAdditionalDetails = () => {
    const details = studentDetailsId === current?.id ? studentDetails : null;
    $("current-appointment-date").textContent = appointmentDateLabel(details?.appointment_date);
    $("current-appointment-time").textContent = textOrDash(details?.time_slot);
    $("current-email").textContent = textOrDash(details?.email);
    $("current-mobile").textContent = textOrDash(details?.mobile_number);
  };

  const syncCurrentStudentDetails = () => {
    const id = current?.id || null;
    if (id !== studentDetailsId) {
      studentDetailsId = id;
      studentDetails = null;
      detailRetryAfter = 0;
      clearEmergency();
      updateAdditionalDetails();
    }
    if (!id) return;
    if (studentDetails || detailRequestId === id || Date.now() < detailRetryAfter) return;
    detailRequestId = id;
    $("operator-extra-message").textContent = "Loading student details...";
    service.getCurrentStudentDetails(id).then(details => {
      if (current?.id !== id) return;
      studentDetails = details;
      updateAdditionalDetails();
      $("operator-extra-message").textContent = "Details from the current appointment.";
    }).catch(error => {
      if (current?.id !== id) return;
      console.warn("Student details unavailable:", error);
      detailRetryAfter = Date.now() + 15000;
      $("operator-extra-message").textContent = "Student details unavailable. Retrying automatically.";
    }).finally(() => {
      if (detailRequestId === id) detailRequestId = null;
    });
  };

  const loadEmergencyIfOpen = () => {
    const panel = $("current-emergency-panel");
    const id = current?.id;
    if (!panel.open || !id || emergencyRequestId === id) return;
    if (emergencyDetailsId === id && emergencyDetails) return;
    emergencyRequestId = id;
    $("current-emergency-message").textContent = "Loading emergency contact...";
    service.getCurrentStudentEmergency(id).then(details => {
      if (current?.id !== id || !panel.open) return;
      emergencyDetailsId = id;
      emergencyDetails = details;
      $("current-emergency-name").textContent = textOrDash(details?.name);
      $("current-emergency-relationship").textContent = textOrDash(details?.relationship);
      $("current-emergency-phone").textContent = textOrDash(details?.phone_number);
      $("current-emergency-message").textContent = "Visible only while this student is assigned to your station.";
    }).catch(error => {
      if (current?.id !== id || !panel.open) return;
      console.warn("Emergency contact unavailable:", error);
      $("current-emergency-message").textContent = "Unable to retrieve emergency contact. Close and reopen to retry.";
    }).finally(() => {
      if (emergencyRequestId === id) emergencyRequestId = null;
    });
  };

  // Display the student assigned to this station.
  const renderWorkspace = () => {
    $("current-queue").textContent =
      formatQueue(current?.queue_number);

    $("current-details").hidden = !current;
    $("current-name").textContent = current?.student_name || "";
    $("current-service").textContent = current?.service_name || "";
    const station = dashboard?.station;
    const hint = $("station-hint");
    const waitingToday = queue.filter(student => ["waiting", "returned"].includes(student.status));
    const ready = waitingToday.filter(student => student.eligible === true).length;
    const later = waitingToday.filter(student => student.eligible === false).length;
    const standby = queue.filter(student => student.status === "standby").length;
    $("desk-ready").textContent = queueFresh ? ready : "—";
    $("desk-waiting").textContent = queueFresh ? waitingToday.length : "—";
    $("desk-later").textContent = queueFresh ? later : "—";
    $("desk-standby").textContent = queueFresh ? standby : "—";
    $("desk-done").textContent = dashboardFresh ? dashboard?.stats?.completed ?? "—" : "—";
    $("desk-status").textContent = !fresh ? "Unavailable" : !station ? "Unassigned" :
      station.status === "offline" ? "Closed" : current ? "Serving" : "Open";
    const scheduled = waitingToday.filter(s => s.eligible === false);
    const future = queue.filter(s => s.status === "upcoming");
    hint.textContent = !queueFresh ? "Cannot load the live queue. Retrying every 3 seconds." :
      !dashboardFresh ? "Queue loaded, but station status is unavailable. Retrying." :
      !station ? "Ask your administrator to assign a camera station." :
      station.status === "offline" ? "Open your station to start calling students." :
      ready ? "A student is ready. Call the next student in queue order." :
      scheduled.length ? `${scheduled.length} waiting today; next scheduled slot: ${scheduled[0].slot}. Calling opens at the appointment hour.` :
      future.length ? `${future.length} upcoming reservation(s); none are eligible to call today.` :
      "No students booked for this service date. The queue refreshes every 3 seconds.";
    hint.hidden = !!current;

    $("current-id").textContent =
      current?.student_number || "—";

    $("current-level").textContent =
      current?.study_level || "—";

    const status = current?.status || "ready";

    const labels = {
      ready: "Ready",
      waiting: "Waiting",
      returned: "Returned",
      called: "Awaiting Arrival",
      in_service: "In Service",
      standby: "Standby",
      completed: "Completed",
      missed: "Missed"
    };

    $("student-status").textContent =
      labels[status] || status;

    $("call-next").hidden = !!current;
    $("confirm-arrival").hidden = status !== "called";
    $("move-standby").hidden = status !== "called";
    $("complete-service").hidden = status !== "in_service";

    $("call-next").disabled =
      busy || !fresh || !station || station.status === "offline" || !ready || !!current;

    $("confirm-arrival").disabled = busy || !fresh;
    $("move-standby").disabled = busy || !fresh;
    $("complete-service").disabled = busy || !fresh;

    updateCountdown();
    syncCurrentStudentDetails();
  };

  const queueStatus = student => {
    if (student.status === "upcoming") return "Upcoming booking";
    if (["waiting", "returned"].includes(student.status)) {
      return student.eligible === true ? "Ready to call" : "Scheduled today";
    }
    const labels = {
      called: "Called", in_service: "In service", standby: "Standby",
      completed: "Completed", missed: "Missed"
    };
    return labels[student.status] || student.status || "Unknown";
  };

  // Display pending students on the station screen, before their calling time too.
  const renderPendingPreview = () => {
    const signature = JSON.stringify({data: queueFresh ? queue : null});
    if (signature === lastPendingRenderSignature) return;
    lastPendingRenderSignature = signature;
    const pending = queue.filter(student => ["waiting", "returned", "upcoming"].includes(student.status));
    const target = $("pending-preview");
    target.replaceChildren();
    $("pending-count").textContent = queueFresh ? String(pending.length) : "—";

    if (!queueFresh) {
      target.textContent = "Live queue unavailable. Retrying automatically.";
      return;
    }
    if (!pending.length) {
      target.textContent = "No waiting or upcoming reservations.";
      return;
    }

    pending.slice(0, 5).forEach(student => {
      const row = document.createElement("div");
      row.className = "pending-item";
      const info = document.createElement("div");
      const title = document.createElement("strong");
      title.textContent = `Queue ${formatQueue(student.queue_number)} · ${student.student_name || "Reserved"}`;
      const details = document.createElement("p");
      details.textContent = [student.date, student.slot, student.service_name].filter(Boolean).join(" · ");
      const state = document.createElement("span");
      state.className = "queue-count";
      state.textContent = queueStatus(student);
      info.append(title, details);
      row.append(info, state);
      target.appendChild(row);
    });
    if (pending.length > 5) {
      const more = document.createElement("p");
      more.className = "muted";
      more.textContent = `${pending.length - 5} more reservation(s) in Queue List.`;
      target.appendChild(more);
    }
  };

  const renderQueue = () => {
    // Do not recreate queue rows every 3 seconds when nothing changed:
    // keeping DOM nodes stable preserves focus on operator action buttons.
    const signature = JSON.stringify({
      data: queueFresh ? queue : null,
      filter: activeFilter, busy, fresh,
      station: dashboard?.station?.status
    });
    if (signature === lastQueueRenderSignature) return;
    lastQueueRenderSignature = signature;
    const list = $("queue-list");
    list.replaceChildren();

    const filtered = queue.filter(student => {
      if (activeFilter === "all") return true;
      if (activeFilter === "ready") return ["waiting", "returned"].includes(student.status) && student.eligible === true;
      if (activeFilter === "waiting") return ["waiting", "returned"].includes(student.status);
      if (activeFilter === "scheduled") return ["waiting", "returned"].includes(student.status) && student.eligible === false;
      return student.status === activeFilter;
    });

    const standbyList = $("standby-list");
    standbyList.replaceChildren();
    const standby = queue.filter(student => student.status === "standby");

    const appendEntry = (student, parent) => {
      const entry = document.createElement("div");
      entry.className = "queue-entry";
      const header = document.createElement("div");
      header.className = "queue-entry-heading";
      const title = document.createElement("strong");
      title.textContent = `Queue ${formatQueue(student.queue_number)}`;
      const state = document.createElement("span");
      state.className = "queue-entry-state";
      if (student.eligible === true && ["waiting", "returned"].includes(student.status)) state.classList.add("is-ready");
      if (student.eligible === false && ["waiting", "returned"].includes(student.status)) state.classList.add("is-scheduled");
      state.textContent = queueStatus(student);
      header.append(title, state);

      const name = document.createElement("p");
      name.textContent = student.student_name || "Reserved";
      const details = document.createElement("p");
      details.textContent = [student.service_name, student.date, student.slot].filter(Boolean).join(" · ");
      entry.append(header, name, details);

      if (student.status === "standby") {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = "Mark Returned";
        button.disabled = busy || !fresh || $("open-workspace").disabled;
        button.addEventListener("click", () => runAction(() => service.markReturned(student.id)));
        entry.appendChild(button);
      }
      parent.appendChild(entry);
    };

    if (!queueFresh) {
      list.textContent = "Could not load the live queue. Retrying every 3 seconds.";
      standbyList.textContent = "Standby queue unavailable.";
      return;
    }
    if (!filtered.length) {
      const empty = document.createElement("p");
      empty.className = "empty-state";
      empty.textContent = activeFilter === "ready"
        ? "No students are eligible to call yet. Check Waiting today for scheduled students."
        : "No students in this category.";
      list.appendChild(empty);
    } else {
      filtered.forEach(student => appendEntry(student, list));
    }

    if (!standby.length) {
      standbyList.textContent = "No students on standby.";
    } else {
      standby.forEach(student => appendEntry(student, standbyList));
    }
  };

  const renderSyncStatus = () => {
    const time = lastSynced ? new Intl.DateTimeFormat("en-PH", {
      timeZone: "Asia/Manila", hour: "2-digit", minute: "2-digit", second: "2-digit",
      hour12: true
    }).format(lastSynced) : null;
    const message = fresh ? `Live queue synced at ${time}` :
      queueFresh ? `Bookings loaded; station status unavailable. Retrying every 3 seconds.` :
      `Live queue unavailable. Retrying every 3 seconds.`;
    $("queue-sync-status").textContent = message;
    $("queue-sync-status").classList.toggle("is-error", !fresh);
    $("queue-list-status").textContent = message;
  };

  const render = () => {
    renderDashboard();
    renderWorkspace();
    renderQueue();
    renderPendingPreview();
    renderSyncStatus();
  };

  // Fetch both endpoints independently, so a station outage does not hide bookings.
  // The in-flight guard prevents a slow request from stacking with 3-second polls.
  const refresh = async () => {
    if (loading) return false;
    loading = true;
    try {
      const [dashboardResult, queueResult] = await Promise.allSettled([
        service.getDashboard(), service.getQueue()
      ]);
      const problems = [];
      if (dashboardResult.status === "fulfilled" && dashboardResult.value && typeof dashboardResult.value === "object") {
        dashboard = dashboardResult.value;
        current = dashboard.current || null;
        dashboardFresh = true;
      } else {
        dashboardFresh = false;
        problems.push(dashboardResult.reason?.message || "Station status unavailable");
      }
      if (queueResult.status === "fulfilled" && Array.isArray(queueResult.value)) {
        queue = queueResult.value;
        queueFresh = true;
      } else {
        queueFresh = false;
        problems.push(queueResult.reason?.message || "Queue list unavailable");
      }
      fresh = dashboardFresh && queueFresh;
      if (fresh) lastSynced = new Date();
      render();
      if (!fresh) throw new Error(problems.join("; "));
      return true;
    } finally {
      loading = false;
    }
  };

  // Run one queue mutation at a time. Never imply an action failed only because its refresh failed.
  const runAction = async action => {
    if (busy || !fresh) return;
    while (loading) await new Promise(resolve => setTimeout(resolve, 30));
    if (busy || !fresh) return;
    busy = true;
    render();
    let actionSucceeded = false;
    try {
      await action();
      actionSucceeded = true;
      await refresh();
      showMessage("Queue updated successfully.");
    } catch (error) {
      console.error(error);
      showMessage(actionSucceeded
        ? "Action saved, but the display could not refresh. Retrying automatically."
        : error.message || "Unable to update the queue.", true);
    } finally {
      busy = false;
      render();
    }
  };

  // Connect buttons to their functions.
  const bindEvents = () => {
    $("current-emergency-panel").addEventListener("toggle", loadEmergencyIfOpen);
    $("shift").addEventListener("click", () => {
      const open = dashboard?.station?.status === "offline";
      runAction(() => service.shift(open));
    });
    document.querySelectorAll(".nav-item").forEach(button => {
      button.addEventListener("click", () => {
        showView(button.dataset.view);
      });
    });

    document.querySelectorAll(".filter-btn").forEach(button => {
      button.addEventListener("click", () => {
        activeFilter = button.dataset.filter;

        document.querySelectorAll(".filter-btn")
          .forEach(item => {
            const selected = item === button;

            item.classList.toggle("active", selected);
            item.setAttribute(
              "aria-pressed",
              String(selected)
            );
          });

        renderQueue();
      });
    });

    $("open-workspace").addEventListener("click", () => {
      if (!$("open-workspace").disabled) {
        showView("workspace");
      }
    });

    $("workspace-back").addEventListener("click", () => {
      showView("overview");
    });
    $("view-all-queue").addEventListener("click", () => showView("queue"));

    $("refresh-dashboard").addEventListener("click", async () => {
      try {
        await refresh();
        showMessage("Queue refreshed.");
      } catch (error) {
        showMessage("Unable to refresh queue.", true);
      }
    });

    $("refresh-queue").addEventListener("click", async () => {
      try {
        await refresh();
        showMessage("Queue refreshed.");
      } catch (error) {
        showMessage("Unable to refresh queue.", true);
      }
    });

    $("call-next").addEventListener("click", () => {
      runAction(service.callNext);
    });

    $("confirm-arrival").addEventListener("click", () => {
      if (current) {
        runAction(() => service.confirmArrival(current.id));
      }
    });

    $("move-standby").addEventListener("click", () => {
      if (current) {
        runAction(() => service.moveToStandby(current.id));
      }
    });

    $("complete-service").addEventListener("click", () => {
      if (!current) {
        return;
      }

      const ticket = current.id;
      runAction(() => service.completeService(ticket));
    });

    $("operator-logout").addEventListener("click", async () => {
      if (!window.confirm("Sign out of ID2Go?")) {
        return;
      }

      $("operator-logout").disabled = true;

      try {
        await service.signOut();
      } catch (error) {
        showMessage(
          error.message || "Unable to sign out.",
          true
        );

        $("operator-logout").disabled = false;
      }
    });
  };

  // Authenticate before polling. A failed initial fetch still retries automatically.
  const initialize = async () => {
    bindEvents();
    let user;
    try {
      user = await service.getOperator();
    } catch (error) {
      console.error(error);
      showMessage(error.message || "Operator sign-in required.", true);
      $("open-workspace").disabled = true;
      $("call-next").disabled = true;
      return;
    }

    $("operator-name").textContent = user.user_metadata?.full_name || "Camera Operator";
    $("operator-email").textContent = user.email || "—";
    showView("workspace");
    try {
      await refresh();
      showMessage("");
    } catch (error) {
      console.error(error);
      showMessage(`Unable to load all queue information: ${error.message}. Retrying every 3 seconds.`, true);
    }

    refreshTimer = setInterval(async () => {
      if (busy || loading || document.hidden) return;
      try {
        await refresh();
        if ($( "operator-feedback" ).classList.contains("error")) showMessage("");
      } catch (error) {
        console.error("Operator queue refresh failed:", error);
        showMessage("Live refresh failed. Retrying every 3 seconds.", true);
      }
    }, REFRESH_INTERVAL_MS);

    countdownTimer = setInterval(updateCountdown, 1000);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && !busy && !loading) {
        refresh().catch(error => showMessage(error.message || "Unable to refresh queue.", true));
      }
    });
  };

  // Stop timers when the page closes.
  window.addEventListener("pagehide", () => {
    if (refreshTimer) {
      clearInterval(refreshTimer);
    }

    if (countdownTimer) {
      clearInterval(countdownTimer);
    }
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initialize);
  } else {
    initialize();
  }
})();