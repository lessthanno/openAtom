/** Starting points on the home page. Each one exercises interaction and saved data. */
export const EXAMPLE_PROMPTS = [
  {
    title: "Expense tracker",
    summary: "Categories, monthly totals, export",
    prompt:
      "Build a personal expense tracker. Users can add, edit, and delete income and expense records with amount, category, date, and notes. Show this month's income, spending, and balance at the top, then a bar chart of spending by category. Support month filters and CSV export. Keep data after refresh, and make it work well on phones.",
  },
  {
    title: "Event signup",
    summary: "Form, capacity, check-in",
    prompt:
      "Build a signup page for an in-person meetup. The top half introduces the event (time, place, agenda). Below that, a form collects name, phone number, and company. Capacity is 30; when full, show a waitlist. Add an admin view that lists signups, searches, and checks people in. Save the data, and warn when a phone number is already used.",
  },
  {
    title: "Habit tracker",
    summary: "Daily check-in, streaks",
    prompt:
      "Build a habit tracker. Users can create habits with an icon and color, tap once a day to check in, and see a 30-day heatmap plus the current streak. Support archiving habits they no longer keep. Save the data, keep the UI clean, and design mobile-first.",
  },
  {
    title: "Reading notes",
    summary: "Shelf, excerpts, search",
    prompt:
      "Build a reading notes app. The shelf shows title, author, progress, and rating. Opening a book lets users save excerpts and thoughts with page numbers. Support searching by title and note text, and export one book's notes as Markdown. Save the data.",
  },
] as const;
