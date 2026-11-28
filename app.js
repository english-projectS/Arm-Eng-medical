(() => {
  "use strict";

  const $ = (selector, scope = document) => scope.querySelector(selector);
  const $$ = (selector, scope = document) => Array.from(scope.querySelectorAll(selector));
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const lerp = (a, b, t) => a + (b - a) * t;
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const finePointer = window.matchMedia("(pointer: fine)").matches;
  const isMobile = window.matchMedia("(max-width: 768px)").matches || !finePointer;

  const hexToRgb = (hex) => {
    const value = hex.replace("#", "");
    return [
      parseInt(value.slice(0, 2), 16) / 255,
      parseInt(value.slice(2, 4), 16) / 255,
      parseInt(value.slice(4, 6), 16) / 255
    ];
  };

  const palettes = [
    [hexToRgb("#d8ff4f"), hexToRgb("#31c99e"), hexToRgb("#ff5c35")],
    [hexToRgb("#8affc1"), hexToRgb("#2e7bff"), hexToRgb("#d8ff4f")],
    [hexToRgb("#ff7a59"), hexToRgb("#ffd166"), hexToRgb("#ff3d81")],
    [hexToRgb("#b18cff"), hexToRgb("#3b5bff"), hexToRgb("#ff5c8a")],
    [hexToRgb("#ffb347"), hexToRgb("#ff5c35"), hexToRgb("#fff2cc")]
  ];

  const shaderState = {
    mouse: { x: window.innerWidth / 2, y: window.innerHeight / 2 },
    mouseTarget: { x: window.innerWidth / 2, y: window.innerHeight / 2 },
    scroll: 0,
    scrollTarget: 0,
    awake: 0,
    awakeTarget: 0,
    click: { x: window.innerWidth / 2, y: window.innerHeight / 2 },
    clickAge: 99,
    palette: palettes[0].map((color) => color.slice()),
    paletteTarget: palettes[0].map((color) => color.slice())
  };

  /* ——— WebGL organism ——— */
  const canvas = $("#organism");
  let gl = null;
  let program = null;
  let uniforms = {};
  let dpr = 1;

  const vertexSource = `
    attribute vec2 a_position;
    void main() {
      gl_Position = vec4(a_position, 0.0, 1.0);
    }
  `;

  const fragmentSource = `
    precision highp float;

    uniform vec2 u_res;
    uniform float u_time;
    uniform vec2 u_mouse;
    uniform float u_scroll;
    uniform float u_awake;
    uniform vec2 u_click;
    uniform float u_clickAge;
    uniform vec3 u_colorA;
    uniform vec3 u_colorB;
    uniform vec3 u_colorC;

    float hash21(vec2 p) {
      p = fract(p * vec2(123.34, 456.21));
      p += dot(p, p + 45.32);
      return fract(p.x * p.y);
    }

    float noise(vec2 p) {
      vec2 i = floor(p);
      vec2 f = fract(p);
      vec2 u = f * f * (3.0 - 2.0 * f);
      float a = hash21(i);
      float b = hash21(i + vec2(1.0, 0.0));
      float c = hash21(i + vec2(0.0, 1.0));
      float d = hash21(i + vec2(1.0, 1.0));
      return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
    }

    float fbm(vec2 p) {
      float value = 0.0;
      float amplitude = 0.5;
      mat2 rotation = mat2(0.80, 0.60, -0.60, 0.80);
      for (int i = 0; i < 2; i++) {
        value += amplitude * noise(p);
        p = rotation * p * 2.03;
        amplitude *= 0.5;
      }
      return value;
    }

    void main() {
      vec2 res = u_res;
      vec2 p = (gl_FragCoord.xy * 2.0 - res) / min(res.x, res.y);
      vec2 m = (u_mouse * 2.0 - res) / min(res.x, res.y);
      vec2 cp = (u_click * 2.0 - res) / min(res.x, res.y);

      float t = u_time * 0.052;
      p *= 1.0 + 0.026 * sin(u_time * 0.42);

      vec2 q = vec2(
        fbm(p * 1.35 + vec2(0.0, t)),
        fbm(p * 1.35 + vec2(5.2, 1.3) - t * 0.82)
      );

      float field = fbm(p * 1.12 + q * 2.55 + vec2(t * 0.46, -t * 0.33));
      float body = smoothstep(0.22, 0.79, field);
      float veins = pow(1.0 - abs(field - 0.545) * 2.15, 10.0);
      veins = clamp(veins, 0.0, 1.0);

      float vertical = smoothstep(-1.0, 1.0, p.y + 0.28 * sin(u_time * 0.09));
      vec3 col = vec3(0.009, 0.011, 0.016);
      col += mix(u_colorA * 0.075, u_colorB * 0.15, vertical);
      col += u_colorA * body * 0.23;
      col += u_colorB * veins * 0.31;

      float centerGlow = exp(-length(p * vec2(0.92, 1.16)) * 1.75);
      col += mix(u_colorB, u_colorC, 0.32) * centerGlow * 0.15;

      float pointerDistance = length(p - m);
      col += u_colorC * exp(-pointerDistance * 2.65) * 0.3;
      col += u_colorA * exp(-pointerDistance * 6.5) * 0.13;

      float ripple = 0.0;

      col += u_colorA * smoothstep(0.0, 1.0, u_scroll) * 0.016;
      col += u_colorC * u_awake * 0.035;

      float vignette = 1.0 - smoothstep(0.26, 1.86, length(p * vec2(1.0, 1.08)));
      col *= mix(0.45, 1.0, vignette);

      float grain = hash21(gl_FragCoord.xy + fract(u_time) * 97.0);
      col += (grain - 0.5) * 0.038;

      col = pow(clamp(col, 0.0, 1.0), vec3(0.92));
      gl_FragColor = vec4(col, 1.0);
    }
  `;

  const compileShader = (type, source) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.warn("Shader error:", gl.getShaderInfoLog(shader));
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  };

  const initWebGL = () => {
    if (!canvas || isMobile) return;
    try {
      gl = canvas.getContext("webgl", {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        powerPreference: "high-performance"
      }) || canvas.getContext("experimental-webgl");

      if (!gl) return;

      const vertex = compileShader(gl.VERTEX_SHADER, vertexSource);
      const fragment = compileShader(gl.FRAGMENT_SHADER, fragmentSource);
      if (!vertex || !fragment) {
        gl = null;
        return;
      }

      program = gl.createProgram();
      gl.attachShader(program, vertex);
      gl.attachShader(program, fragment);
      gl.linkProgram(program);

      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        console.warn("Program error:", gl.getProgramInfoLog(program));
        gl = null;
        return;
      }

      gl.useProgram(program);

      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(
        gl.ARRAY_BUFFER,
        new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
        gl.STATIC_DRAW
      );

      const position = gl.getAttribLocation(program, "a_position");
      gl.enableVertexAttribArray(position);
      gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);

      ["u_res", "u_time", "u_mouse", "u_scroll", "u_awake", "u_click", "u_clickAge", "u_colorA", "u_colorB", "u_colorC"].forEach((name) => {
        uniforms[name] = gl.getUniformLocation(program, name);
      });

      resizeWebGL();
    } catch (error) {
      console.warn("WebGL unavailable:", error);
      gl = null;
    }
  };

  const resizeWebGL = () => {
    dpr = 1;
    if (!canvas) return;
    canvas.width = Math.max(1, Math.floor(window.innerWidth * dpr));
    canvas.height = Math.max(1, Math.floor(window.innerHeight * dpr));
    if (gl) gl.viewport(0, 0, canvas.width, canvas.height);
  };

  const renderWebGL = (now, dt) => {
    if (!gl || !program) return;

    const time = reduceMotion ? 3.2 : (now - startTime) / 1000;

    shaderState.mouse.x = lerp(shaderState.mouse.x, shaderState.mouseTarget.x, 1 - Math.exp(-dt * 4.2));
    shaderState.mouse.y = lerp(shaderState.mouse.y, shaderState.mouseTarget.y, 1 - Math.exp(-dt * 4.2));
    shaderState.scroll = lerp(shaderState.scroll, shaderState.scrollTarget, 1 - Math.exp(-dt * 4));
    shaderState.awake = lerp(shaderState.awake, shaderState.awakeTarget, 1 - Math.exp(-dt * 2.5));
    shaderState.clickAge += dt;

    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        shaderState.palette[i][j] = lerp(
          shaderState.palette[i][j],
          shaderState.paletteTarget[i][j],
          1 - Math.exp(-dt * 1.9)
        );
      }
    }

    gl.uniform2f(uniforms.u_res, canvas.width, canvas.height);
    gl.uniform1f(uniforms.u_time, time);
    gl.uniform2f(
      uniforms.u_mouse,
      shaderState.mouse.x * dpr,
      (window.innerHeight - shaderState.mouse.y) * dpr
    );
    gl.uniform1f(uniforms.u_scroll, shaderState.scroll);
    gl.uniform1f(uniforms.u_awake, shaderState.awake);
    gl.uniform2f(
      uniforms.u_click,
      shaderState.click.x * dpr,
      (window.innerHeight - shaderState.click.y) * dpr
    );
    gl.uniform1f(uniforms.u_clickAge, shaderState.clickAge);
    gl.uniform3fv(uniforms.u_colorA, shaderState.palette[0]);
    gl.uniform3fv(uniforms.u_colorB, shaderState.palette[1]);
    gl.uniform3fv(uniforms.u_colorC, shaderState.palette[2]);

    gl.drawArrays(gl.TRIANGLES, 0, 6);
  };

  /* ——— custom cursor ——— */
  const cursor = $(".cursor");
  const cursorDot = $(".cursor__dot");
  const cursorRing = $(".cursor__ring");
  const cursorLabel = $(".cursor__label");
  const cursorPosition = {
    dotX: window.innerWidth / 2,
    dotY: window.innerHeight / 2,
    ringX: window.innerWidth / 2,
    ringY: window.innerHeight / 2
  };

  const updateCursor = (dt) => {
    if (!cursor || !finePointer) return;
    const dotFactor = 1 - Math.exp(-dt * 22);
    const ringFactor = 1 - Math.exp(-dt * 9);

    cursorPosition.dotX = lerp(cursorPosition.dotX, shaderState.mouseTarget.x, dotFactor);
    cursorPosition.dotY = lerp(cursorPosition.dotY, shaderState.mouseTarget.y, dotFactor);
    cursorPosition.ringX = lerp(cursorPosition.ringX, shaderState.mouseTarget.x, ringFactor);
    cursorPosition.ringY = lerp(cursorPosition.ringY, shaderState.mouseTarget.y, ringFactor);

    if (cursorDot) {
      cursorDot.style.transform = `translate3d(${cursorPosition.dotX}px, ${cursorPosition.dotY}px, 0)`;
    }
    if (cursorRing) {
      cursorRing.style.transform = `translate3d(${cursorPosition.ringX}px, ${cursorPosition.ringY}px, 0)`;
    }
  };

  const setCursorHover = (element) => {
    if (!cursor) return;
    const hover = element && element.closest("a, button, [data-cursor]");
    cursor.classList.toggle("is-hover", Boolean(hover));
    if (cursorLabel) {
      const label = hover && hover.dataset ? hover.dataset.cursor : "";
      cursorLabel.textContent = label && label !== "hover" ? label : "";
    }
  };

  window.addEventListener("pointermove", (event) => {
    shaderState.mouseTarget.x = event.clientX;
    shaderState.mouseTarget.y = event.clientY;
    if (event.pointerType !== "touch") setCursorHover(event.target);
  }, { passive: true });

  window.addEventListener("pointerdown", () => {
    if (cursor) cursor.classList.add("is-down");
  }, { passive: true });

  window.addEventListener("pointerup", () => {
    if (cursor) cursor.classList.remove("is-down");
  }, { passive: true });

  window.addEventListener("pointerleave", () => {
    if (cursor) cursor.classList.remove("is-hover");
  });

  /* ——— reveal on scroll ——— */
  const revealElements = $$(".reveal, .display");
  if ("IntersectionObserver" in window) {
    const revealObserver = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        entry.target.classList.add("is-inview");
        revealObserver.unobserve(entry.target);
      });
    }, {
      threshold: 0.12,
      rootMargin: "0px 0px -6% 0px"
    });

    revealElements.forEach((element) => {
      if (element.dataset.delay) {
        element.style.setProperty("--d", element.dataset.delay);
      }
      revealObserver.observe(element);
    });
  } else {
    revealElements.forEach((element) => element.classList.add("is-inview"));
  }

  /* ——— scroll, scenes, progress ——— */
  const progressBar = $(".scrollbar span");
  const sceneNumber = $("#scene-number");
  const sceneName = $("#scene-name");
  const sections = $$("[data-scene]");
  let currentScene = -1;

  const setScene = (index, section) => {
    if (!section || index === currentScene) return;
    currentScene = index;
    if (sceneNumber) sceneNumber.textContent = String(index + 1).padStart(2, "0");
    if (sceneName) sceneName.textContent = section.dataset.sceneName || "";
    document.documentElement.style.setProperty("--accent", section.dataset.accent || "#d8ff4f");
    shaderState.paletteTarget = palettes[index].map((color) => color.slice());
  };

  const updateScroll = () => {
    const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
    const progress = maxScroll > 0 ? clamp(window.scrollY / maxScroll, 0, 1) : 0;
    shaderState.scrollTarget = progress;
    if (progressBar) progressBar.style.width = `${progress * 100}%`;
  };

  if ("IntersectionObserver" in window && sections.length) {
    const sceneObserver = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        setScene(Number(entry.target.dataset.scene), entry.target);
      });
    }, {
      rootMargin: "-45% 0px -45% 0px",
      threshold: 0
    });

    sections.forEach((section) => sceneObserver.observe(section));
    setScene(0, sections[0]);
  }

  window.addEventListener("scroll", updateScroll, { passive: true });
  window.addEventListener("resize", () => {
    resizeWebGL();
    updateScroll();
  }, { passive: true });

  /* ——— hero parallax ——— */
  const heroCenter = $(".hero__center");
  if (heroCenter && !reduceMotion) {
    window.addEventListener("pointermove", (event) => {
      if (event.pointerType === "touch") return;
      const x = event.clientX / window.innerWidth - 0.5;
      const y = event.clientY / window.innerHeight - 0.5;
      heroCenter.style.setProperty("--px", `${x * 18}px`);
      heroCenter.style.setProperty("--py", `${y * 14}px`);
    }, { passive: true });
  }

  /* ——— pulse counter & breath phase ——— */
  const bpmElement = $("#bpm");
  if (bpmElement) {
    setInterval(() => {
      bpmElement.textContent = String(62 + Math.floor(Math.random() * 10));
    }, 2600);
  }

  const breathPhase = $("#breathPhase");
  if (breathPhase) {
    let inhale = true;
    setInterval(() => {
      inhale = !inhale;
      breathPhase.textContent = inhale ? "вдох" : "выдох";
    }, 4000);
  }

  /* ——— audio organism ——— */
  const soundToggle = $(".sound-toggle");
  const soundToggleText = $(".sound-toggle__text");
  const voiceToggle = $(".voice-toggle");
  const voiceToggleText = $(".voice-toggle__text");
  const visualizer = $("#visualizer");
  const bars = [];

  if (visualizer) {
    const barCount = 52;
    for (let i = 0; i < barCount; i++) {
      const bar = document.createElement("span");
      bar.className = "visualizer__bar";
      bar.style.setProperty("--i", i);
      bar.style.setProperty("--idle", (0.14 + Math.random() * 0.68).toFixed(2));
      visualizer.appendChild(bar);
      bars.push(bar);
    }
  }

  const AudioEngine = {
    ctx: null,
    master: null,
    analyser: null,
    data: null,
    playing: false,

    init() {
      if (this.ctx) return;
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (!AudioContext) return;

      const ctx = new AudioContext();
      this.ctx = ctx;
      this.master = ctx.createGain();
      this.master.gain.value = 0.0001;

      this.analyser = ctx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.84;
      this.data = new Uint8Array(this.analyser.frequencyBinCount);

      this.master.connect(this.analyser);
      this.analyser.connect(ctx.destination);

      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = 640;
      filter.Q.value = 0.8;

      const bus = ctx.createGain();
      bus.gain.value = 0.52;
      bus.connect(filter);
      filter.connect(this.master);

      const voices = [
        { frequency: 55, type: "sine", gain: 0.28, detune: -6 },
        { frequency: 82.41, type: "triangle", gain: 0.18, detune: 4 },
        { frequency: 110, type: "sine", gain: 0.15, detune: -9 },
        { frequency: 164.81, type: "triangle", gain: 0.08, detune: 7 },
        { frequency: 220, type: "sine", gain: 0.045, detune: -3 }
      ];

      voices.forEach((voice) => {
        const oscillator = ctx.createOscillator();
        const gain = ctx.createGain();
        oscillator.type = voice.type;
        oscillator.frequency.value = voice.frequency;
        oscillator.detune.value = voice.detune;
        gain.gain.value = voice.gain;
        oscillator.connect(gain);
        gain.connect(bus);
        oscillator.start();
      });

      const shimmer = ctx.createOscillator();
      const shimmerGain = ctx.createGain();
      shimmer.type = "sine";
      shimmer.frequency.value = 329.63;
      shimmerGain.gain.value = 0.018;
      shimmer.connect(shimmerGain);
      shimmerGain.connect(bus);
      shimmer.start();

      const lfo = ctx.createOscillator();
      const lfoGain = ctx.createGain();
      lfo.frequency.value = 0.06;
      lfoGain.gain.value = 250;
      lfo.connect(lfoGain);
      lfoGain.connect(filter.frequency);
      lfo.start();
    },

    async toggle(force) {
      this.init();
      if (!this.ctx) return;

      if (this.ctx.state === "suspended") await this.ctx.resume();

      const next = typeof force === "boolean" ? force : !this.playing;
      const now = this.ctx.currentTime;
      const gain = this.master.gain;

      gain.cancelScheduledValues(now);
      gain.setValueAtTime(Math.max(gain.value, 0.0001), now);
      gain.exponentialRampToValueAtTime(next ? 0.56 : 0.0001, now + (next ? 1.9 : 0.7));

      this.playing = next;
      updateAudioUI(next);
    },

    chime() {
      if (!this.ctx || !this.playing) return;
      const ctx = this.ctx;
      const now = ctx.currentTime;
      [523.25, 659.25, 783.99, 1046.5].forEach((frequency, index) => {
        const oscillator = ctx.createOscillator();
        const gain = ctx.createGain();
        oscillator.type = "sine";
        oscillator.frequency.value = frequency;
        const start = now + index * 0.11;
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(0.1, start + 0.025);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 2.1);
        oscillator.connect(gain);
        gain.connect(this.master);
        oscillator.start(start);
        oscillator.stop(start + 2.4);
      });
    }
  };

  const updateAudioUI = (on) => {
    if (soundToggle) {
      soundToggle.setAttribute("aria-pressed", String(on));
      soundToggle.setAttribute("aria-label", on ? "Выключить звук" : "Включить звук");
    }
    if (soundToggleText) soundToggleText.textContent = on ? "выключить звук" : "включить звук";
    if (voiceToggle) {
      voiceToggle.setAttribute("aria-pressed", String(on));
      voiceToggle.setAttribute("aria-label", on ? "Выключить голос" : "Услышать голос");
    }
    if (voiceToggleText) voiceToggleText.textContent = on ? "выключить голос" : "услышать голос";
    if (visualizer) visualizer.classList.toggle("is-live", on);
    if (!on) bars.forEach((bar) => { bar.style.transform = ""; });
  };

  if (soundToggle) soundToggle.addEventListener("click", () => AudioEngine.toggle());
  if (voiceToggle) voiceToggle.addEventListener("click", () => AudioEngine.toggle());

  const updateVisualizer = () => {
    if (!AudioEngine.analyser || !AudioEngine.data || !bars.length) return;
    AudioEngine.analyser.getByteFrequencyData(AudioEngine.data);
    const length = AudioEngine.data.length;
    bars.forEach((bar, index) => {
      const normalized = index / (bars.length - 1);
      const bin = Math.min(length - 1, Math.floor(Math.pow(normalized, 1.55) * length * 0.74));
      const value = AudioEngine.data[bin] / 255;
      const scale = 0.06 + value * 0.9;
      bar.style.transform = `scaleY(${scale.toFixed(3)})`;
    });
  };

  /* ——— wake interaction ——— */
  const wakeButton = $(".wake");
  const wakeLabel = $(".wake__label");
  let awake = false;
  let wakeTimeout = null;

  const burst = () => {
    if (!wakeButton || reduceMotion) return;
    const rect = wakeButton.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    const radius = Math.min(window.innerWidth, window.innerHeight) * 0.46;
    const count = window.innerWidth < 600 ? 26 : 48;

    for (let i = 0; i < count; i++) {
      const spark = document.createElement("span");
      const angle = (Math.PI * 2 * i) / count + Math.random() * 0.24;
      const distance = 70 + Math.random() * radius;
      const size = 2 + Math.random() * 5;
      spark.className = "spark";
      spark.style.left = `${centerX}px`;
      spark.style.top = `${centerY}px`;
      spark.style.width = `${size}px`;
      spark.style.height = `${size}px`;
      spark.style.background = i % 4 === 0 ? "#fff" : "var(--accent)";
      spark.style.boxShadow = `0 0 ${8 + size * 2}px var(--accent)`;
      document.body.appendChild(spark);

      const animation = spark.animate([
        { transform: "translate(-50%, -50%) scale(1)", opacity: 1 },
        {
          transform: `translate(calc(-50% + ${Math.cos(angle) * distance}px), calc(-50% + ${Math.sin(angle) * distance}px)) scale(${0.15 + Math.random() * 0.45})`,
          opacity: 0
        }
      ], {
        duration: 900 + Math.random() * 1000,
        easing: "cubic-bezier(0.16, 1, 0.3, 1)",
        fill: "forwards"
      });

      animation.onfinish = () => spark.remove();
    }
  };

  if (wakeButton) {
    wakeButton.addEventListener("click", () => {
      awake = !awake;
      document.body.classList.toggle("is-awake", awake);
      shaderState.awakeTarget = awake ? 1 : 0;
      shaderState.click.x = window.innerWidth / 2;
      shaderState.click.y = window.innerHeight / 2;
      shaderState.clickAge = 0;
      if (wakeLabel) wakeLabel.textContent = awake ? "он проснулся" : "прикоснуться";

      if (awake) {
        burst();
        AudioEngine.chime();
        clearTimeout(wakeTimeout);
        wakeTimeout = setTimeout(() => {
          awake = false;
          document.body.classList.remove("is-awake");
          shaderState.awakeTarget = 0;
          if (wakeLabel) wakeLabel.textContent = "прикоснуться";
        }, 6500);
      } else {
        clearTimeout(wakeTimeout);
      }
    });
  }

  document.addEventListener("keydown", (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key === "p" || key === "п") {
      shaderState.click.x = window.innerWidth / 2;
      shaderState.click.y = window.innerHeight / 2;
      shaderState.clickAge = 0;
    }
  });

  /* ——— main loop ——— */
  let startTime = performance.now();
  let lastTime = startTime;

  let frameSkip = 0;
  const tick = (now) => {
    requestAnimationFrame(tick);
    if (document.hidden) {
      lastTime = now;
      return;
    }
    const dt = Math.min((now - lastTime) / 1000, 0.05);
    lastTime = now;
    updateCursor(dt);
    if (!isMobile && frameSkip++ % 2 === 0) renderWebGL(now, dt);
    if (AudioEngine.playing) updateVisualizer();
  };

  if (isMobile && canvas) canvas.style.display = "none";
  /* ——— start ——— */
  initWebGL();
  updateScroll();
  requestAnimationFrame(tick);

  window.addEventListener("load", updateScroll);
})();
