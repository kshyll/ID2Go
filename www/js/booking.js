document.addEventListener("DOMContentLoaded", async () => {
  const db = window.ID2GoDB;

  const TIME_SLOTS = [
    "8:00–9:00 AM",
    "9:00–10:00 AM",
    "10:00–11:00 AM",
    "11:00 AM–12:00 PM",
    "1:00–2:00 PM",
    "2:00–3:00 PM",
    "3:00–4:00 PM",
    "4:00–5:00 PM"
  ];

  function formatDateString(year, month, day) {
    const m = month < 10 ? `0${month}` : month;
    const d = day < 10 ? `0${day}` : day;
    return `${year}-${m}-${d}`;
  }

  const currentUser = await window.ID2GoSession.requireRole("student");
  if (!currentUser) return;

  const manilaNow = () =>
    new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Manila" }));
  const today = () => {
    const d = manilaNow();
    return formatDateString(d.getFullYear(), d.getMonth() + 1, d.getDate());
  };

  const userProfileCacheKey = `id2go_user_profile_${currentUser.id}`;
  const userBookingCacheKey = `id2go_active_appointment_${currentUser.id}`;

  // Clear legacy unscoped keys so different accounts on the same device never mix
  localStorage.removeItem("id2go_user_profile");
  localStorage.removeItem("id2go_active_student_id");
  localStorage.removeItem("id2go_active_appointment");

  // Booking system state
  let bookingData = {
    service: "First-Time ID Picture Taking",
    studentInfo: {},
    selectedDate: null,
    selectedTimeSlot: null,
    queueNumber: "",
    activeBooking: null
  };

  // Calendar State
  let currentDate = manilaNow();
  let currentYear = currentDate.getFullYear();
  let currentMonth = currentDate.getMonth();

  // DOM Elements
  const steps = {
    1: document.getElementById("step-1"),
    2: document.getElementById("step-2"),
    3: document.getElementById("step-3"),
    4: document.getElementById("step-4"),
    5: document.getElementById("step-5")
  };

  function goToStep(stepNumber) {
    Object.keys(steps).forEach((key) => {
      if (steps[key]) {
        steps[key].classList.remove("active");
      }
    });
    if (steps[stepNumber]) {
      steps[stepNumber].classList.add("active");
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  // GLOBAL NAVIGATION BACK BUTTON HANDLER
  document.querySelectorAll(".nav-back-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const targetStep = btn.getAttribute("data-target");
      if (targetStep) {
        goToStep(parseInt(targetStep, 10));
      }
    });
  });

  /* ==================== LOCK & PREFILL OWNER IDENTITY ==================== */
  function applyReadOnlyStyle(el) {
    if (!el) return;
    el.readOnly = true;
    el.style.backgroundColor = "#f1f5f9";
    el.style.color = "#475569";
    el.style.cursor = "not-allowed";
  }

  function setSelectValueSmart(selectId, rawValue) {
    const el = document.getElementById(selectId);
    if (!el || !rawValue) return;

    const clean = String(rawValue).trim();
    for (const opt of el.options) {
      if (opt.value.toLowerCase() === clean.toLowerCase()) {
        el.value = opt.value;
        return;
      }
    }

    const aliases = {
      bsit: "BS Information Technology",
      bscs: "BS Computer Science",
      bsis: "BS Information Systems",
      bsba: "BS Business Administration",
      bsa: "BS Accountancy",
      bsn: "BS Nursing",
      bsce: "BS Civil Engineering",
      "1": "1st Year",
      "2": "2nd Year",
      "3": "3rd Year",
      "4": "4th Year",
      "5": "5th Year"
    };

    const mapped = aliases[clean.toLowerCase()];
    if (mapped) {
      el.value = mapped;
    }
  }

  function lockOwnerIdentityFields(hasExistingIdentity) {
    const emailEl = document.getElementById("email");
    const fullNameEl = document.getElementById("fullName");
    const studentIdEl = document.getElementById("studentId");

    if (emailEl && currentUser.email) {
      emailEl.value = currentUser.email;
      applyReadOnlyStyle(emailEl);
    }

    if (hasExistingIdentity) {
      if (fullNameEl && fullNameEl.value.trim()) {
        applyReadOnlyStyle(fullNameEl);
      }
      if (studentIdEl && studentIdEl.value.trim()) {
        applyReadOnlyStyle(studentIdEl);
      }
    }
  }

  async function loadAndPopulateOwnerProfile() {
    let profile = null;

    if (db) {
      try {
        const { data, error } = await db
          .from("student_profiles")
          .select("*")
          .eq("user_id", currentUser.id)
          .maybeSingle();

        if (error) {
          console.warn("[ID2GO Booking] student_profiles query error:", error.message);
        } else if (data) {
          profile = {
            fullName: data.full_name || "",
            studentId: data.student_id || "",
            courseProgram: data.course_program || "",
            yearLevel: data.year_level || "",
            email: currentUser.email || data.email || "",
            mobileNumber: data.mobile_number || "",
            emergencyName: data.emergency_name || "",
            emergencyRelationship: data.emergency_relationship || "",
            emergencyPhone: data.emergency_phone || ""
          };
          localStorage.setItem(userProfileCacheKey, JSON.stringify(profile));
        }
      } catch (err) {
        console.warn("[ID2GO Booking] Profile fetch exception:", err);
      }
    }

    if (!profile) {
      const cached = localStorage.getItem(userProfileCacheKey);
      if (cached) {
        try {
          profile = JSON.parse(cached);
        } catch (e) {
          console.warn("[ID2GO Booking] Invalid cached profile:", e);
        }
      }
    }

    const setInput = (id, val) => {
      const el = document.getElementById(id);
      if (el && val) el.value = val;
    };

    if (profile) {
      bookingData.studentInfo = profile;
      setInput("fullName", profile.fullName);
      setInput("studentId", profile.studentId);
      setSelectValueSmart("courseProgram", profile.courseProgram);
      setSelectValueSmart("yearLevel", profile.yearLevel);
      setInput("email", currentUser.email || profile.email);
      setInput("mobileNumber", profile.mobileNumber);
      setInput("emergencyName", profile.emergencyName);
      setSelectValueSmart("emergencyRelationship", profile.emergencyRelationship);
      setInput("emergencyPhone", profile.emergencyPhone);

      const hasIdentity = Boolean(
        profile.fullName?.trim() && profile.studentId?.trim()
      );
      lockOwnerIdentityFields(hasIdentity);
    } else {
      lockOwnerIdentityFields(false);
    }
  }

  /* ==================== TITLE CASE VALIDATION ==================== */
  function setupTitleCaseValidation(inputElement) {
    if (!inputElement) return;

    function formatTitleCase(value) {
      return value.replace(/\b\w/g, (char) => char.toUpperCase());
    }

    inputElement.addEventListener("input", (e) => {
      if (e.target.readOnly) return;
      const start = e.target.selectionStart;
      const end = e.target.selectionEnd;
      e.target.value = formatTitleCase(e.target.value);
      e.target.setSelectionRange(start, end);
    });

    inputElement.addEventListener("blur", (e) => {
      if (e.target.readOnly) return;
      e.target.value = formatTitleCase(e.target.value.trim());
    });
  }

  setupTitleCaseValidation(document.getElementById("fullName"));
  setupTitleCaseValidation(document.getElementById("emergencyName"));

  function formatStatusLabel(rawStatus) {
    const clean = String(rawStatus || "Confirmed").trim();
    const lower = clean.toLowerCase();
    if (lower === "completed" || lower === "done") return "Completed";
    if (lower === "in_service") return "In Service";
    return clean.charAt(0).toUpperCase() + clean.slice(1);
  }

  /* ==================== RENDER FULL DETAILS IN STEP 5 ==================== */
  function renderDetailsStep(data) {
    if (!data) return;

    const fallback = bookingData.studentInfo || {};
    const statusLabel = formatStatusLabel(data.status);

    document.getElementById("generated-queue-number").textContent =
      data.queueNumber || "—";
    document.getElementById("conf-service-title").textContent =
      data.service || "First-Time ID Picture Taking";

    const step5Badge = document.querySelector("#step-5 .status-badge");
    if (step5Badge) {
      step5Badge.textContent = statusLabel;
    }

    document.getElementById("conf-student-name").textContent =
      data.fullName || fallback.fullName || "-";
    document.getElementById("conf-student-id").textContent =
      data.studentId || fallback.studentId || "-";

    const course = data.courseProgram || fallback.courseProgram || "";
    const year = data.yearLevel || fallback.yearLevel || "";
    document.getElementById("conf-student-course").textContent =
      course && year ? `${course} (${year})` : course || year || "-";

    document.getElementById("conf-student-email").textContent =
      data.email || fallback.email || currentUser.email || "-";
    document.getElementById("conf-student-mobile").textContent =
      data.mobileNumber || fallback.mobileNumber || "-";

    const rawDate = data.date || data.appointment_date || data.selectedDate;
    if (rawDate) {
      const [y, m, d] = String(rawDate).split("-").map(Number);
      const dateObj = new Date(y, m - 1, d);
      document.getElementById("conf-date-display").textContent =
        dateObj.toLocaleDateString("en-US", {
          month: "long",
          day: "numeric",
          year: "numeric"
        });
    } else {
      document.getElementById("conf-date-display").textContent = "-";
    }

    document.getElementById("conf-time-display").textContent =
      data.time || data.selectedTimeSlot || "-";

    const emerName = data.emergencyName || fallback.emergencyName || "";
    const emerRel =
      data.emergencyRelationship || fallback.emergencyRelationship || "";
    document.getElementById("conf-emergency-name").textContent =
      emerName && emerRel ? `${emerName} (${emerRel})` : emerName || "-";
    document.getElementById("conf-emergency-phone").textContent =
      data.emergencyPhone || fallback.emergencyPhone || "-";
  }

  /* ==================== EXISTING APPOINTMENT CHECK ==================== */
  async function checkExistingAppointment() {
    let existingAppointment = null;
    const next = document.getElementById("btn-step1-next");
    const firstTimeRadio = document.querySelector(
      'input[name="id_service"][value="First-Time ID Picture Taking"]'
    );

    if (firstTimeRadio) {
      firstTimeRadio.disabled = false;
      firstTimeRadio.checked = true;
      const label = firstTimeRadio.closest("label");
      if (label) {
        label.classList.add("selected");
        label.title = "";
      }
    }

    if (next) {
      next.disabled = false;
      next.textContent = "Next";
    }

    if (db) {
      try {
        // Show any non-cancelled appointment (including Confirmed, Waiting, In Service, and Completed)
        const { data, error } = await db
          .from("appointments")
          .select("*")
          .eq("user_id", currentUser.id)
          .order("created_at", { ascending: false });

        if (error) throw error;

        const cancelledStatuses = new Set(["cancelled", "canceled"]);

        const matchedRow = (data || []).find((row) => {
          const status = String(row.status || "").trim().toLowerCase();
          return !cancelledStatuses.has(status);
        });

        if (matchedRow) {
          const prof = bookingData.studentInfo || {};
          existingAppointment = {
            service: matchedRow.service || "First-Time ID Picture Taking",
            date: matchedRow.appointment_date,
            time: matchedRow.time_slot,
            queueNumber: matchedRow.queue_number,
            fullName: matchedRow.full_name || prof.fullName || "",
            studentId: matchedRow.student_id || prof.studentId || "",
            courseProgram: matchedRow.course_program || prof.courseProgram || "",
            yearLevel: matchedRow.year_level || prof.yearLevel || "",
            email: matchedRow.email || prof.email || currentUser.email || "",
            mobileNumber: matchedRow.mobile_number || prof.mobileNumber || "",
            emergencyName: matchedRow.emergency_name || prof.emergencyName || "",
            emergencyRelationship:
              matchedRow.emergency_relationship || prof.emergencyRelationship || "",
            emergencyPhone: matchedRow.emergency_phone || prof.emergencyPhone || "",
            status: matchedRow.status || "Confirmed",
            dbId: matchedRow.id
          };
          localStorage.setItem(
            userBookingCacheKey,
            JSON.stringify(existingAppointment)
          );
        } else {
          localStorage.removeItem(userBookingCacheKey);
        }
      } catch (err) {
        console.error("[ID2GO Booking] Appointment lookup failed:", err);
        alert("Unable to verify your appointment. Reload before booking again.");
        if (next) next.disabled = true;
        return;
      }
    }

    const existingCard = document.getElementById("existing-appointment-card");
    const newBookingContainer = document.getElementById(
      "new-booking-container"
    );
    const step1Indicator = document.getElementById("step1-indicator");
    const statusBadge = document.querySelector(
      "#existing-appointment-card .status-badge-active"
    );
    const cancelBtn = document.getElementById("btn-cancel-booking");

    if (existingAppointment && existingCard && newBookingContainer) {
      bookingData.activeBooking = existingAppointment;

      const rawStatus = String(existingAppointment.status || "").trim().toLowerCase();
      const isCompleted = rawStatus === "completed" || rawStatus === "done";

      if (statusBadge) {
        statusBadge.textContent = isCompleted ? "Completed" : "Active Booking";
      }

      // Hide Cancel button if the appointment is already Completed
      if (cancelBtn) {
        cancelBtn.style.display = isCompleted ? "none" : "block";
      }

      document.getElementById("active-queue-no").textContent =
        existingAppointment.queueNumber || "—";
      document.getElementById("existing-service-name").textContent =
        existingAppointment.service;

      if (existingAppointment.date) {
        const [y, m, d] = String(existingAppointment.date).split("-").map(Number);
        const dateObj = new Date(y, m - 1, d);
        document.getElementById("active-booking-date").textContent =
          dateObj.toLocaleDateString("en-US", {
            month: "long",
            day: "numeric",
            year: "numeric"
          });
      }

      document.getElementById("active-booking-time").textContent =
        existingAppointment.time || "—";

      if (step1Indicator) {
        step1Indicator.textContent = isCompleted
          ? "Completed Appointment Details"
          : "Active Appointment Details";
      }

      existingCard.style.display = "block";
      newBookingContainer.style.display = "none";
    } else if (existingCard && newBookingContainer) {
      bookingData.activeBooking = null;
      existingCard.style.display = "none";
      newBookingContainer.style.display = "block";
      if (step1Indicator) {
        step1Indicator.textContent = "Step 1 of 4: Select Service";
      }
    }
  }

  // View Details Click Handler
  const btnViewActiveDetails = document.getElementById(
    "btn-view-appointment-details"
  );
  if (btnViewActiveDetails) {
    btnViewActiveDetails.addEventListener("click", () => {
      if (bookingData.activeBooking) {
        renderDetailsStep(bookingData.activeBooking);
        goToStep(5);
      }
    });
  }

  // Cancel Booking Click Handler
  const btnCancelBooking = document.getElementById("btn-cancel-booking");
  if (btnCancelBooking) {
    btnCancelBooking.addEventListener("click", async () => {
      const active = bookingData.activeBooking;
      if (!active) return;

      const confirmCancel = confirm(
        "Are you sure you want to cancel your active appointment?"
      );
      if (!confirmCancel) return;

      btnCancelBooking.disabled = true;
      btnCancelBooking.textContent = "Cancelling...";

      if (db) {
        try {
          const { error } = await db.rpc("cancel_appointment", {
            p_appointment_id: active.dbId
          });
          if (error) throw error;
        } catch (err) {
          alert(`Cancellation failed: ${err.message}`);
          btnCancelBooking.disabled = false;
          btnCancelBooking.textContent = "Cancel Booking";
          return;
        }
      }

      localStorage.removeItem(userBookingCacheKey);
      bookingData.activeBooking = null;

      btnCancelBooking.disabled = false;
      btnCancelBooking.textContent = "Cancel Booking";

      alert("Your appointment has been cancelled.");
      await checkExistingAppointment();
    });
  }

  /* ==================== STEP 1 ==================== */
  const btnStep1Next = document.getElementById("btn-step1-next");
  if (btnStep1Next) {
    btnStep1Next.addEventListener("click", () => {
      if (bookingData.activeBooking) {
        renderDetailsStep(bookingData.activeBooking);
        goToStep(5);
        return;
      }
      const selectedRadio = document.querySelector(
        'input[name="id_service"]:checked'
      );
      bookingData.service = selectedRadio
        ? selectedRadio.value
        : "First-Time ID Picture Taking";
      goToStep(2);
    });
  }

  /* ==================== STEP 2: SYNC WITH STUDENT PROFILE ==================== */
  const studentInfoForm = document.getElementById("student-info-form");
  if (studentInfoForm) {
    studentInfoForm.addEventListener("submit", async (e) => {
      e.preventDefault();

      const btnStep2Next = document.getElementById("btn-step2-next");
      const titleCase = (str) =>
        str.trim().replace(/\b\w/g, (c) => c.toUpperCase());

      const studentIdVal = document.getElementById("studentId").value.trim();
      if (!/^[0-9A-Za-z-]{4,15}$/.test(studentIdVal)) {
        alert("Please enter a valid Student ID (e.g., 2023-0001).");
        document.getElementById("studentId").focus();
        return;
      }

      const info = {
        fullName: titleCase(document.getElementById("fullName").value),
        studentId: studentIdVal,
        courseProgram: document.getElementById("courseProgram").value,
        yearLevel: document.getElementById("yearLevel").value,
        email: currentUser.email,
        mobileNumber: document.getElementById("mobileNumber").value.trim(),
        emergencyName: titleCase(
          document.getElementById("emergencyName").value
        ),
        emergencyRelationship: document.getElementById(
          "emergencyRelationship"
        ).value,
        emergencyPhone: document.getElementById("emergencyPhone").value.trim()
      };

      if (btnStep2Next) {
        btnStep2Next.disabled = true;
        btnStep2Next.textContent = "Syncing Profile...";
      }

      if (db) {
        try {
          const profilePayload = {
            user_id: currentUser.id,
            student_id: info.studentId,
            full_name: info.fullName,
            course_program: info.courseProgram,
            year_level: info.yearLevel,
            email: info.email,
            mobile_number: info.mobileNumber,
            emergency_name: info.emergencyName,
            emergency_relationship: info.emergencyRelationship,
            emergency_phone: info.emergencyPhone,
            updated_at: new Date().toISOString()
          };

          const { error } = await db
            .from("student_profiles")
            .upsert(profilePayload, { onConflict: "user_id" });

          if (error) {
            if (error.code === "23505") {
              alert(
                "This Student ID is already registered to another account. Each student must book using their own account."
              );
              if (btnStep2Next) {
                btnStep2Next.disabled = false;
                btnStep2Next.textContent = "Save and Continue";
              }
              return;
            }
            throw error;
          }
        } catch (err) {
          console.error("[ID2GO Booking] Profile sync error:", err);
          alert(
            `Unable to verify and save your student profile: ${
              err.message || "Please try again."
            }`
          );
          if (btnStep2Next) {
            btnStep2Next.disabled = false;
            btnStep2Next.textContent = "Save and Continue";
          }
          return;
        }
      }

      localStorage.setItem(userProfileCacheKey, JSON.stringify(info));
      bookingData.studentInfo = info;

      lockOwnerIdentityFields(true);

      if (btnStep2Next) {
        btnStep2Next.disabled = false;
        btnStep2Next.textContent = "Save and Continue";
      }

      renderCalendar();
      goToStep(3);
    });
  }

  /* ==================== STEP 3: CALENDAR & TIME SLOTS ==================== */
  const monthYearLabel = document.getElementById("calendar-month-year");
  const calendarDaysContainer = document.getElementById("calendar-days");
  const prevMonthBtn = document.getElementById("prev-month");
  const nextMonthBtn = document.getElementById("next-month");
  const timeSlotsList = document.getElementById("time-slots-list");
  const selectedDateLabel = document.getElementById("selected-date-label");
  const btnStep3Next = document.getElementById("btn-step3-next");

  if (prevMonthBtn) {
    prevMonthBtn.addEventListener("click", () => {
      currentMonth--;
      if (currentMonth < 0) {
        currentMonth = 11;
        currentYear--;
      }
      renderCalendar();
    });
  }

  if (nextMonthBtn) {
    nextMonthBtn.addEventListener("click", () => {
      currentMonth++;
      if (currentMonth > 11) {
        currentMonth = 0;
        currentYear++;
      }
      renderCalendar();
    });
  }

  const monthNames = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December"
  ];

  function renderCalendar() {
    if (!monthYearLabel || !calendarDaysContainer) return;

    monthYearLabel.textContent = `${monthNames[currentMonth]} ${currentYear}`;
    calendarDaysContainer.innerHTML = "";

    const firstDayIndex = new Date(currentYear, currentMonth, 1).getDay();
    const totalDaysInMonth = new Date(
      currentYear,
      currentMonth + 1,
      0
    ).getDate();

    for (let i = 0; i < firstDayIndex; i++) {
      const emptyDiv = document.createElement("div");
      emptyDiv.classList.add("cal-day", "empty");
      calendarDaysContainer.appendChild(emptyDiv);
    }

    for (let day = 1; day <= totalDaysInMonth; day++) {
      const dayEl = document.createElement("button");
      dayEl.type = "button";
      dayEl.classList.add("cal-day");
      dayEl.textContent = day;

      const fullDate = new Date(currentYear, currentMonth, day);
      const dayOfWeek = fullDate.getDay();
      const dateString = formatDateString(currentYear, currentMonth + 1, day);
      dayEl.setAttribute(
        "aria-label",
        fullDate.toLocaleDateString("en-PH", {
          weekday: "long",
          year: "numeric",
          month: "long",
          day: "numeric"
        })
      );
      dayEl.setAttribute(
        "aria-pressed",
        String(bookingData.selectedDate === dateString)
      );

      if (dayOfWeek === 0 || dateString < today()) {
        dayEl.classList.add("sunday");
        dayEl.disabled = true;
        dayEl.title = dateString < today() ? "Past date" : "Closed on Sundays";
      } else {
        if (bookingData.selectedDate === dateString) {
          dayEl.classList.add("selected");
        }

        dayEl.addEventListener("click", () => {
          document.querySelectorAll(".cal-day").forEach((el) => {
            el.classList.remove("selected");
            if (el.tagName === "BUTTON") el.setAttribute("aria-pressed", "false");
          });
          dayEl.classList.add("selected");
          dayEl.setAttribute("aria-pressed", "true");
          bookingData.selectedDate = dateString;
          bookingData.selectedTimeSlot = null;
          if (btnStep3Next) btnStep3Next.disabled = true;

          renderTimeSlots(dateString, fullDate);
        });
      }

      calendarDaysContainer.appendChild(dayEl);
    }

    if (bookingData.selectedDate) {
      const [y, m, d] = bookingData.selectedDate.split("-").map(Number);
      renderTimeSlots(bookingData.selectedDate, new Date(y, m - 1, d));
    } else {
      if (timeSlotsList) {
        timeSlotsList.innerHTML = `<p class="selected-date-subtext" style="grid-column: span 2;">Please select a date from the calendar above.</p>`;
      }
      if (selectedDateLabel) {
        selectedDateLabel.textContent = "Select a date from the calendar";
      }
    }
  }

  let availabilityRequestId = 0;
  let lastSlotSignature = null;

  async function renderTimeSlots(dateString, fullDate, options = {}) {
    if (!timeSlotsList || !selectedDateLabel) return;
    const requestId = ++availabilityRequestId;

    if (!options.silent) {
      timeSlotsList.innerHTML =
        '<p class="selected-date-subtext">Checking live availability...</p>';
    }

    const formattedDateText = fullDate.toLocaleDateString("en-PH", {
      weekday: "long",
      month: "long",
      day: "numeric",
      year: "numeric"
    });
    selectedDateLabel.textContent = `Schedule for ${formattedDateText}`;

    let response;
    try {
      const { data, error } = await db.rpc("booking_slot_status", {
        p_date: dateString
      });
      if (error) throw error;
      if (!data || !Array.isArray(data.slots)) {
        throw new Error("Booking availability response is invalid.");
      }
      response = data;
    } catch (error) {
      if (
        requestId !== availabilityRequestId ||
        bookingData.selectedDate !== dateString
      )
        return;
      console.error("Booking availability failed:", error);
      timeSlotsList.textContent =
        "Live availability is unavailable. Check your connection and try again.";
      bookingData.selectedTimeSlot = null;
      if (btnStep3Next) btnStep3Next.disabled = true;
      return;
    }

    if (
      requestId !== availabilityRequestId ||
      bookingData.selectedDate !== dateString
    )
      return;
    const signature = `${dateString}:${JSON.stringify(response.slots)}`;
    if (options.silent && signature === lastSlotSignature) return;
    lastSlotSignature = signature;

    const statusFor = {
      available: "Available",
      in_progress: "Accepting now",
      full: "Fully booked",
      closed: "Booking closed",
      stations_closed: "Stations closed",
      past: "Already ended",
      sunday: "Closed Sunday",
      invalid: "Unavailable"
    };

    const chosen = bookingData.selectedTimeSlot;
    timeSlotsList.replaceChildren();
    const serverSlots = new Map(response.slots.map((slot) => [slot.slot, slot]));

    TIME_SLOTS.forEach((slotText) => {
      const slot = serverSlots.get(slotText);
      const selectable = Boolean(slot?.bookable);
      const remaining = Number(slot?.remaining ?? 0);
      const state = String(slot?.status || "invalid");
      const slotEl = document.createElement("button");
      slotEl.type = "button";
      slotEl.className = "slot-item";
      slotEl.disabled = !selectable;
      slotEl.dataset.status = state;
      slotEl.setAttribute("aria-pressed", String(selectable && chosen === slotText));
      slotEl.setAttribute(
        "aria-label",
        `${slotText}, ${
          selectable
            ? `${remaining} spaces available`
            : statusFor[state] || "Unavailable"
        }`
      );

      const title = document.createElement("span");
      title.className = "slot-time";
      title.textContent = slotText;
      const count = document.createElement("span");
      count.className = "slot-count";
      count.textContent = selectable
        ? `${remaining} left`
        : statusFor[state] || "Unavailable";
      slotEl.append(title, count);

      if (selectable) {
        if (state === "in_progress") {
          slotEl.classList.add("slot-in-progress");
          const label = document.createElement("span");
          label.className = "slot-live-label";
          label.textContent = "Ongoing hour";
          slotEl.appendChild(label);
        }
        if (chosen === slotText) slotEl.classList.add("selected");
        slotEl.addEventListener("click", () => {
          bookingData.selectedTimeSlot = slotText;
          timeSlotsList.querySelectorAll(".slot-item").forEach((el) => {
            el.classList.toggle("selected", el === slotEl);
            el.setAttribute("aria-pressed", String(el === slotEl));
          });
          if (btnStep3Next) btnStep3Next.disabled = false;
        });
      } else {
        slotEl.classList.add("disabled");
      }
      timeSlotsList.appendChild(slotEl);
    });

    if (chosen && !response.slots.some((s) => s.slot === chosen && s.bookable)) {
      bookingData.selectedTimeSlot = null;
    }
    if (btnStep3Next) btnStep3Next.disabled = !bookingData.selectedTimeSlot;

    const availabilityMessage = document.getElementById("slot-availability-help");
    if (availabilityMessage) {
      availabilityMessage.textContent =
        `Today's ongoing hour can be booked until ${response.cutoff_minutes} minutes before it ends, ` +
        "while a station is accepting students. Spaces update automatically.";
    }
    const refreshedAt = document.getElementById("slot-last-updated");
    if (refreshedAt) refreshedAt.textContent = "Live slots checked";
  }

  async function refreshSelectedDay(options = {}) {
    if (!bookingData.selectedDate) return;
    const [y, m, d] = bookingData.selectedDate.split("-").map(Number);
    await renderTimeSlots(
      bookingData.selectedDate,
      new Date(y, m - 1, d),
      options
    );
  }

  const slotRefreshButton = document.getElementById("btn-refresh-slots");
  slotRefreshButton?.addEventListener("click", () => refreshSelectedDay());

  const availabilityInterval = setInterval(() => {
    if (steps[3]?.classList.contains("active") && !document.hidden) {
      refreshSelectedDay({ silent: true });
    }
  }, 15000);

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && steps[3]?.classList.contains("active")) {
      refreshSelectedDay({ silent: true });
    }
  });
  window.addEventListener("pagehide", () => clearInterval(availabilityInterval), {
    once: true
  });

  if (btnStep3Next) {
    btnStep3Next.addEventListener("click", async () => {
      if (!bookingData.selectedDate || !bookingData.selectedTimeSlot) return;
      btnStep3Next.disabled = true;
      const chosen = bookingData.selectedTimeSlot;
      await refreshSelectedDay({ silent: true });
      if (bookingData.selectedTimeSlot !== chosen) {
        alert("That time slot has just closed or filled. Please choose another.");
        return;
      }
      populateReviewStep();
      goToStep(4);
    });
  }

  /* ==================== STEP 4: REVIEW & CONFIRM ==================== */
  const btnConfirmBooking = document.getElementById("btn-confirm-booking");

  function populateReviewStep() {
    document.getElementById("review-service").textContent = bookingData.service;
    document.getElementById("review-student-name").textContent =
      bookingData.studentInfo.fullName || "N/A";
    document.getElementById("review-student-course").textContent = `${
      bookingData.studentInfo.courseProgram || ""
    } (${bookingData.studentInfo.yearLevel || ""})`;

    if (bookingData.selectedDate) {
      const [y, m, d] = bookingData.selectedDate.split("-").map(Number);
      const dateObj = new Date(y, m - 1, d);
      document.getElementById("review-date").textContent =
        dateObj.toLocaleDateString("en-US", {
          month: "long",
          day: "numeric",
          year: "numeric"
        });
    }

    document.getElementById("review-time").textContent =
      bookingData.selectedTimeSlot || "N/A";
    document.getElementById("review-emergency").textContent = `${
      bookingData.studentInfo.emergencyName || ""
    } (${bookingData.studentInfo.emergencyRelationship || ""})`;
  }

  if (btnConfirmBooking) {
    btnConfirmBooking.addEventListener("click", async () => {
      if (btnConfirmBooking.disabled) return;
      btnConfirmBooking.disabled = true;
      btnConfirmBooking.textContent = "Processing...";

      const { selectedDate, selectedTimeSlot, studentInfo, service } =
        bookingData;
      let saved;
      try {
        const { data, error } = await db.rpc("book_appointment", {
          p_service: service,
          p_date: selectedDate,
          p_time_slot: selectedTimeSlot
        });
        if (error) throw error;
        if (!data?.id || !data.queue_number) {
          throw new Error("Invalid booking response");
        }
        saved = data;
      } catch (error) {
        alert(`Booking failed: ${error.message || "Please try again."}`);
        btnConfirmBooking.disabled = false;
        btnConfirmBooking.textContent = "Confirm Booking";
        bookingData.selectedTimeSlot = null;
        goToStep(3);
        await refreshSelectedDay();
        return;
      }

      const confirmedRecord = {
        service,
        date: selectedDate,
        time: selectedTimeSlot,
        queueNumber: saved.queue_number,
        fullName: studentInfo.fullName,
        studentId: studentInfo.studentId,
        courseProgram: studentInfo.courseProgram,
        yearLevel: studentInfo.yearLevel,
        email: studentInfo.email,
        mobileNumber: studentInfo.mobileNumber,
        emergencyName: studentInfo.emergencyName,
        emergencyRelationship: studentInfo.emergencyRelationship,
        emergencyPhone: studentInfo.emergencyPhone,
        status: "Confirmed",
        dbId: saved.id
      };

      bookingData.queueNumber = saved.queue_number;
      bookingData.activeBooking = confirmedRecord;
      localStorage.setItem(
        userBookingCacheKey,
        JSON.stringify(confirmedRecord)
      );

      btnConfirmBooking.disabled = false;
      btnConfirmBooking.textContent = "Confirm Booking";

      renderDetailsStep(confirmedRecord);
      goToStep(5);
    });
  }

  // Navigate to Dashboard from Step 5
  const btnBackHome = document.getElementById("btn-back-home");
  if (btnBackHome) {
    btnBackHome.addEventListener("click", () => {
      window.location.href = "dashboard.html";
    });
  }

  // Initial Load
  await loadAndPopulateOwnerProfile();
  await checkExistingAppointment();
});