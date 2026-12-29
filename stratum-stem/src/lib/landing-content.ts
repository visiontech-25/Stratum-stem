export const servicePaths = [
  {
    id: "studio",
    eyebrow: "Idea to production",
    title: "Engineering Studio",
    audience: "For founders, teams, and organisations building real hardware.",
    description:
      "We turn engineering briefs into tested prototypes—covering custom PCBs, embedded firmware, secure IoT telemetry, and industrial automation—delivered with full technical documentation.",
    topics: ["Electronics & PCB", "Firmware & IoT", "Automation"],
    nextStep: "Explore Engineering Studio",
    href: "#inquiry",
    note: "Fixed scope and clear milestones agreed before work begins.",
  },
  {
    id: "academy",
    eyebrow: "Learn by building",
    title: "Academy",
    audience: "For students, families, schools, and universities.",
    description:
      "Practical STEM programs taught on real microcontrollers, sensors, and circuits. Every course lists its level, age guidance, schedule, and kit policy up front.",
    topics: ["Hands-on STEM", "Embedded Coding", "Robotics & IoT"],
    nextStep: "Explore Academy",
    href: "#courses",
    note: "Request a cohort or workshop session directly—no account required.",
  },
] as const;

/** Short audience labels shown inside the landing hero band. */
export const audiences = [
  "Individuals",
  "Students",
  "Schools",
  "Universities",
  "Businesses",
  "Organisations",
] as const;

/** Continuous auto-scrolling capabilities marquee strip right beneath the hero. */
export const techMarquee = [
  "ESP32 & STM32",
  "Custom KiCad PCB",
  "MQTT over TLS",
  "Modbus & OPC UA",
  "PLC Automation",
  "Signed OTA Firmware",
  "Live IoT Telemetry",
  "Hands-on STEM Labs",
] as const;

export const missionStatement = {
  eyebrow: "Who we are",
  title: "Curiosity, engineered into real-world impact.",
  body: "Stratum Stem unites an applied Engineering Studio with a hands-on STEM Academy—equipping people, schools, and organisations to design, build, and understand connected technology.",
  pillars: [
    {
      icon: "spark",
      title: "Inspire",
      text: "Demonstrate what is possible with working hardware, not slide decks.",
    },
    {
      icon: "layers",
      title: "Equip",
      text: "Deliver practical skills, clean schematics, and modern tooling.",
    },
    {
      icon: "people",
      title: "Empower",
      text: "Help teams and learners deploy connected systems with confidence.",
    },
  ],
} as const;

export const studioCapabilities = [
  {
    icon: "chip",
    title: "Electronics & PCB design",
    text: "Schematics, multi-layer layouts, BOM sourcing, and bring-up.",
  },
  {
    icon: "code",
    title: "Embedded firmware",
    text: "Reliable C/C++ and RTOS firmware for ESP32, STM32, and Arduino.",
  },
  {
    icon: "signal",
    title: "IoT & connected systems",
    text: "Encrypted telemetry pipelines linking field sensors to web dashboards.",
  },
  {
    icon: "sliders",
    title: "PLC & automation",
    text: "Control logic, sensor integration, and safe process automation.",
  },
  {
    icon: "network",
    title: "Industrial protocols",
    text: "Modbus, OPC UA, and MQTT Sparkplug B for plant-floor visibility.",
  },
  {
    icon: "doc",
    title: "Prototyping & handover",
    text: "Bench-tested prototypes backed by clean CAD, code, and test notes.",
  },
] as const;

export const academyAreas = [
  {
    icon: "bolt",
    title: "Electronics foundations",
    text: "Circuits, power, sensors, and safe soldering on real boards.",
  },
  {
    icon: "code",
    title: "Coding on hardware",
    text: "Write code that moves motors, reads sensors, and drives displays.",
  },
  {
    icon: "signal",
    title: "Connected projects",
    text: "Send live sensor telemetry securely from bench to browser.",
  },
  {
    icon: "sliders",
    title: "Automation basics",
    text: "Understand feedback loops, actuators, and machine control.",
  },
] as const;

export const howItWorks = [
  {
    step: "1",
    title: "Ask",
    text: "Share your goal or learning interest—no account required.",
  },
  {
    step: "2",
    title: "Shape",
    text: "We validate feasibility and confirm scope, schedule, and costs.",
  },
  {
    step: "3",
    title: "Build",
    text: "We prototype, code, and test in transparent milestones.",
  },
  {
    step: "4",
    title: "Verify",
    text: "Review working hardware or live telemetry before handover.",
  },
] as const;

export const showcaseSlots = [
  {
    icon: "chip",
    title: "Custom PCB & firmware lab",
    tag: "Engineering Studio",
    image: "/showcase/pcb-hardware.jpg",
    alt: "Matte-black and teal STM32 printed circuit board with gold traces and oscilloscope probe on an engineering bench",
    text: "Multi-layer board bring-up, signal probing, and embedded firmware verification.",
  },
  {
    icon: "signal",
    title: "Industrial IoT sensor node",
    tag: "Connected Systems",
    image: "/showcase/iot-sensor.jpg",
    alt: "Machined dark-slate anodized aluminum IoT environmental sensor enclosure with teal status indicator and copper wiring",
    text: "Ruggedized field enclosures engineered for reliable encrypted telemetry.",
  },
  {
    icon: "book",
    title: "Hands-on STEM workbench",
    tag: "Academy Lab",
    image: "/showcase/stem-academy.jpg",
    alt: "Modern robotics and electronics workbench with breadboards, ultrasonic sensor, aluminum chassis, and multimeter",
    text: "Structured practical sessions on real microcontrollers, sensors, and chassis kits.",
  },
  {
    icon: "play",
    title: "Live telemetry control desk",
    tag: "Simulations & Demos",
    image: "/showcase/telemetry-desk.jpg",
    alt: "Engineering studio desk with curved monitor displaying teal and amber telemetry waveforms beside an ESP32 board",
    text: "Real-time diagnostics, sensor waveforms, and labelled circuit simulations.",
  },
] as const;

export const learningAreas = [
  { icon: "bolt", title: "Electronics", text: "Circuits, sensors, and power fundamentals." },
  { icon: "code", title: "Coding", text: "Programming ESP32, STM32, and Arduino." },
  {
    icon: "signal",
    title: "Connected devices",
    text: "Telemetry, networks, and IoT workflows.",
  },
  { icon: "sliders", title: "Automation", text: "Control logic and applied robotics." },
] as const;

export const courseDisclosure = [
  "Target audience and age guidance",
  "Exact hardware and coding outcomes",
  "Level, schedule, and delivery format",
  "Kit policy and what to bring",
] as const;

export const kitPolicy = {
  title: "Bring your own kit, or source one",
  body: "Sessions run on accessible hardware like ESP32 and Arduino boards. Bring your own gear or ask us to recommend a starter kit—hardware kits are listed separately from tuition.",
} as const;

export const standards = [
  {
    icon: "check",
    title: "Hardware first",
    text: "We build, probe, and verify real circuits before making claims.",
  },
  {
    icon: "doc",
    title: "Written scope",
    text: "Goals, milestones, and deliverables are agreed clearly upfront.",
  },
  {
    icon: "shield",
    title: "Secure by design",
    text: "Per-device credentials, TLS encryption, and signed firmware updates.",
  },
  {
    icon: "play",
    title: "Honest demos",
    text: "Simulations are always labelled; physical prototypes are tested live.",
  },
] as const;

export const priceDisclosures = [
  { title: "Included work", text: "Design, instruction, and review covered by the fee." },
  { title: "Separate items", text: "Optional hardware kits, fabrication, or shipping." },
  {
    title: "Currency & payment",
    text: "Clearly stated on every published plan before checkout.",
  },
  { title: "Applicable terms", text: "Plain-language versioned terms linked alongside pricing." },
] as const;

export const skillGroups = [
  {
    title: "Embedded & IoT",
    items: ["ESP32", "STM32", "Arduino", "MQTT", "OTA updates"],
  },
  { title: "Industrial", items: ["PLC logic", "Modbus", "OPC UA", "Sparkplug B"] },
  { title: "Hardware", items: ["Schematics", "PCB layout", "Enclosure CAD"] },
  { title: "Software", items: ["TypeScript", "Next.js", "PostgreSQL", "Dashboards"] },
  { title: "Education", items: ["Hands-on STEM", "Curriculum", "Child safety"] },
] as const;

export const footerLinks = [
  { label: "Services", href: "#services" },
  { label: "Showcase", href: "#showcase" },
  { label: "Courses", href: "#courses" },
  { label: "See it working", href: "#demo" },
  { label: "FAQ", href: "#faq" },
  { label: "Team", href: "#team" },
] as const;

export const landingFaqs = [
  {
    id: "difference",
    question: "What is the difference between Engineering Studio and Academy?",
    answer:
      "Engineering Studio partners with founders, businesses, and institutions to design, prototype, and document custom hardware and IoT systems. Academy delivers hands-on STEM courses and workshops for learners, schools, and universities.",
  },
  {
    id: "who",
    question: "Who do you work with?",
    answer:
      "Individuals, students, families, schools, universities, startups, and industrial teams looking to build real technology or learn practical engineering skills.",
  },
  {
    id: "kit",
    question: "Do I need my own hardware kit?",
    answer:
      "You can bring your own ESP32 or Arduino kit, or ask us to point you to a compatible set. Hardware kits are separate from class fees unless explicitly stated on a course page.",
  },
  {
    id: "browse",
    question: "Do I need an account to explore or ask a question?",
    answer:
      "No. Browsing the site and submitting an inquiry work without creating an account. Accounts are only needed for enrolled customer workflows.",
  },
  {
    id: "registration",
    question: "How does account sign-up work?",
    answer:
      "Sign up with email and password (plus email confirmation) or continue with Google when enabled. Signing in unlocks customer setup and support controls without automatically enrolling you in a paid plan.",
  },
  {
    id: "courses",
    question: "How are courses and workshops scheduled?",
    answer:
      "Each published course states its level, age guidance, delivery mode, schedule, and kit policy. You can request a cohort or workshop session directly through the Academy booking page.",
  },
  {
    id: "demo",
    question: "Are demonstrations real hardware or simulations?",
    answer:
      "Both are clearly separated. In-person workshop visits showcase physical equipment; online circuit models are always labelled as simulations along with what they do and do not represent.",
  },
  {
    id: "privacy",
    question: "How is my inquiry data handled?",
    answer:
      "Inquiries are protected by anti-abuse verification and used only to reply to your request. Optional marketing, analytics, and child-photo permissions remain separate and off by default.",
  },
] as const;

export const plannedInquiryFields = [
  { label: "Name", purpose: "How you would like to be addressed." },
  { label: "Email", purpose: "Where we send our reply." },
  { label: "Interest", purpose: "Academy learning or an Engineering Studio project." },
  {
    label: "Message",
    purpose: "A brief summary—leave out passwords or sensitive records.",
  },
] as const;

export const inquiryTips = [
  "Choose Academy learning or Engineering Studio project.",
  "Share the problem, goal, or age group in a few sentences.",
  "Note any boards or sensors you already own.",
  "Exclude passwords and sensitive personal documents.",
] as const;
