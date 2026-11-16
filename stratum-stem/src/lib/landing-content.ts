export const servicePaths = [
  {
    id: "studio",
    eyebrow: "From question to prototype",
    title: "Engineering Studio",
    audience: "For individuals and organisations with an engineering idea or problem to explore.",
    description:
      "Bring us the problem or the idea. We help you shape a clear brief, check what is practical and build a working prototype, from electronics and firmware to connected and automated systems. Every project is scoped and agreed before work starts.",
    topics: ["Electronics", "Firmware", "Connected systems"],
    nextStep: "Check project inquiry availability",
    href: "#inquiry",
    note: "Send a project request when intake is enabled; scope and timing must be agreed separately.",
  },
  {
    id: "academy",
    eyebrow: "Learn by building",
    title: "Academy",
    audience: "For learners, families and educators interested in hands-on STEM.",
    description:
      "Discover how electronics and code work together by learning through making. Courses are practical and taught on real hardware, and each one states who it suits, the level, how it runs and what you need to bring.",
    topics: ["Hands-on STEM", "Coding", "Learning by making"],
    nextStep: "Explore course availability",
    href: "#courses",
    note: "Request a learning session when intake is enabled; a request does not enroll you or reserve a place.",
  },
] as const;

/** Short statements shown under the hero. Descriptive, not evidence. */
export const audiences = [
  "Individuals",
  "Students",
  "Schools",
  "Universities",
  "Businesses",
  "Organisations",
] as const;

export const missionStatement = {
  eyebrow: "Who we are",
  title: "Curiosity, turned into real-world solutions.",
  body: "From electronics and coding to engineering design, prototyping and hands-on STEM learning, we turn curiosity into real-world solutions. Through our Engineering Studio and Academy, we inspire, equip and empower individuals, schools, universities and businesses to explore, create and innovate.",
  pillars: [
    {
      icon: "spark",
      title: "Inspire",
      text: "Show what is possible with real devices, not slides.",
    },
    {
      icon: "layers",
      title: "Equip",
      text: "Give people the skills, tools and guidance to build.",
    },
    {
      icon: "people",
      title: "Empower",
      text: "Help people and organisations create with confidence.",
    },
  ],
} as const;

export const studioCapabilities = [
  {
    icon: "chip",
    title: "Electronics and PCB design",
    text: "Schematics, board layout and prototype electronics for your idea.",
  },
  {
    icon: "code",
    title: "Firmware and embedded code",
    text: "Software for microcontrollers such as ESP32 and Arduino boards.",
  },
  {
    icon: "signal",
    title: "IoT and connected systems",
    text: "Sensors, devices and data that connect to the web and to each other.",
  },
  {
    icon: "sliders",
    title: "PLC and industrial automation",
    text: "Control logic and automation for machines and processes.",
  },
  {
    icon: "network",
    title: "Industrial protocols",
    text: "Modbus, OPC UA and MQTT with Sparkplug for industrial data.",
  },
  {
    icon: "doc",
    title: "Prototyping and documentation",
    text: "Working prototypes handed over with clear technical documentation.",
  },
] as const;

export const academyAreas = [
  {
    icon: "bolt",
    title: "Electronics foundations",
    text: "How circuits, sensors and components really work.",
  },
  {
    icon: "code",
    title: "Coding with real hardware",
    text: "Write code and watch it move, light up and sense the world.",
  },
  {
    icon: "signal",
    title: "Connected projects",
    text: "Build devices that send and receive data over the internet.",
  },
  {
    icon: "sliders",
    title: "Automation basics",
    text: "Learn how machines are controlled and automated.",
  },
] as const;

export const howItWorks = [
  {
    step: "1",
    title: "Ask",
    text: "Tell us what you want to build or learn. No account is needed to ask.",
  },
  {
    step: "2",
    title: "Shape",
    text: "We clarify the goal, check what is practical and agree scope in writing.",
  },
  {
    step: "3",
    title: "Build",
    text: "We design, code and test, or learn by making, in clear stages.",
  },
  {
    step: "4",
    title: "See it work",
    text: "You see the result in a demonstration before you rely on it.",
  },
] as const;

export const showcaseSlots = [
  {
    icon: "play",
    title: "Prototype videos",
    text: "Short clips of approved Engineering Studio prototypes.",
  },
  {
    icon: "camera",
    title: "Workshop photos",
    text: "Approved photos of the workshop and equipment.",
  },
  {
    icon: "book",
    title: "Learning in action",
    text: "Approved Academy media. Images of children need separate permission.",
  },
  {
    icon: "chip",
    title: "Simulations",
    text: "Clearly labelled simulations of circuits and firmware.",
  },
] as const;

export const learningAreas = [
  { icon: "bolt", title: "Electronics", text: "Circuits, sensors and components." },
  { icon: "code", title: "Coding", text: "Programming real microcontrollers." },
  {
    icon: "signal",
    title: "Connected devices",
    text: "Data, networks and the internet of things.",
  },
  { icon: "sliders", title: "Automation", text: "Control systems and how machines are automated." },
] as const;

export const courseDisclosure = [
  "Who the course suits and the age guidance",
  "What you will learn and build",
  "Level, schedule and how it runs",
  "What you need to bring, including hardware",
] as const;

export const kitPolicy = {
  title: "Your hardware, your choice",
  body: "Courses are taught on hardware such as ESP32 and Arduino boards. Bring your own, or ask us to help you find one. Kits are separate from class fees, and each course states its own kit policy.",
} as const;

export const standards = [
  {
    icon: "check",
    title: "Practical first",
    text: "We build and test real things, then explain what we learned.",
  },
  {
    icon: "doc",
    title: "Clear scope",
    text: "Goals, stages and responsibilities are agreed before work begins.",
  },
  {
    icon: "shield",
    title: "Secure by design",
    text: "Connected products use per-device credentials, encrypted connections and signed firmware updates.",
  },
  {
    icon: "play",
    title: "Honest demonstrations",
    text: "Simulations are labelled as simulations. Real systems are shown working in person or live.",
  },
] as const;

export const priceDisclosures = [
  { title: "What is included", text: "The work, lessons and support covered by the price." },
  { title: "What is separate", text: "Anything extra, such as hardware, kits or materials." },
  {
    title: "Currency and payment options",
    text: "Shown clearly with each plan before you commit.",
  },
  { title: "Terms that apply", text: "The reviewed terms for that service, in plain language." },
] as const;

export const skillGroups = [
  {
    title: "Embedded and IoT",
    items: ["ESP32", "Arduino", "MQTT", "Sensors and actuators", "OTA updates"],
  },
  { title: "Industrial", items: ["PLC programming", "Modbus", "OPC UA", "MQTT with Sparkplug"] },
  { title: "Hardware design", items: ["Schematics", "PCB layout", "Prototyping"] },
  { title: "Software", items: ["TypeScript", "Web dashboards", "Databases"] },
  { title: "Teaching", items: ["Hands-on STEM", "Lesson design", "Child safety"] },
] as const;

export const footerLinks = [
  { label: "Services", href: "#services" },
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
      "Engineering Studio is for people and organisations with an engineering idea or problem: we help scope it, prototype it and document it. Academy is for people who want to learn: hands-on STEM, coding and electronics through making.",
  },
  {
    id: "who",
    question: "Who is this for?",
    answer:
      "Individuals, students, families, schools, universities, businesses and organisations. Wherever there is an idea to explore or a problem to solve, we want to help.",
  },
  {
    id: "kit",
    question: "Do I need my own kit or hardware?",
    answer:
      "Courses are taught on hardware such as ESP32 and Arduino boards. You can bring your own, or ask us to help you find one. Kits are separate from class fees, and each course states its own kit policy. Do not assume a kit is included.",
  },
  {
    id: "browse",
    question: "Do I need an account to explore?",
    answer:
      "No. Browsing the public site is account-free. The planned inquiry workflow will also be account-free, but inquiry submission is not enabled in this preview.",
  },
  {
    id: "registration",
    question: "How will registration and email confirmation work?",
    answer:
      "Registration is not available yet. The planned email/password path requires email confirmation in the same browser, an explicit Continue action and server verification of the confirmed identity. Separate customer setup must then record the required details and applicable approved terms. Google sign-in also needs customer setup. Signing in alone does not enroll you in a course or create a customer account.",
  },
  {
    id: "courses",
    question: "Which courses, ages and kits are available?",
    answer:
      "No approved course catalogue is published yet. Each future course needs its own reviewed age guidance, level, learning mode, schedule and kit policy. Do not assume a kit is included or that a course is suitable for a particular age.",
  },
  {
    id: "project",
    question: "Can I send a project brief or book a visit?",
    answer:
      "Not in this preview. Project inquiries, workshop visits and live sessions remain unavailable until their intake, location, safety and scheduling arrangements are reviewed and enabled. There is no booking or file-upload tool here.",
  },
  {
    id: "pricing",
    question: "Can I pay or reserve a place here?",
    answer:
      "No. Approved prices and payment workflows are not published or enabled. This page cannot accept payments, reserve places or confirm enrollment.",
  },
  {
    id: "privacy",
    question: "Does this preview collect an inquiry or optional consent?",
    answer:
      "No. There are no inquiry entry fields, submission, analytics trackers or third-party media embeds on this page. Future inquiries need a reviewed privacy notice; optional marketing, analytics and child-photo permissions must stay separate, default off and revocable.",
  },
] as const;

// Descriptive copy only: this is not a form schema, persistence contract or legal approval.
export const plannedInquiryFields = [
  { label: "Name", purpose: "How you would like to be addressed." },
  { label: "Email", purpose: "Where a reply could be sent; typed email is not verified identity." },
  { label: "Interest", purpose: "Academy learning or an Engineering Studio project." },
  {
    label: "Message",
    purpose: "A brief question, without passwords or sensitive personal details.",
  },
] as const;

export const inquiryTips = [
  "Say whether you are asking about Academy learning or an Engineering Studio project.",
  "Describe the idea, problem or goal in a few sentences.",
  "Mention any hardware you already own.",
  "Leave out passwords and sensitive personal details.",
] as const;
