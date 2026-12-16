// Industry starter packs. A new workspace picks one at sign-up and gets its pipeline stages,
// automatic messages, quick replies, a keyword rule and a sample template. Everything stays
// editable afterwards; the pack is only a starting point.

const AFTER_HOURS = (team) =>
  `Thanks for your message, {{first_name}}! Our ${team} is offline right now (working hours: {{hours}}). We'll get back to you on the next working day.`;

export const INDUSTRIES = {
  general: {
    label: 'General business',
    stages: ['New', 'In progress', 'Waiting on customer', 'Won', 'Lost'],
    welcome_text: 'Hi {{first_name}}, thanks for contacting {{company}}! Someone from our team will reply shortly. How can we help?',
    after_hours_text: AFTER_HOURS('team'),
    canned: [
      ['Greeting', 'Hi {{first_name}}, this is {{agent}} from {{company}}. How can I help you today?'],
      ['Ask for details', 'Could you share a few more details so we can help you faster?'],
      ['Looking into it', 'Thanks, {{first_name}}. I am looking into this and will update you shortly.'],
      ['Anything else?', 'Is there anything else we can help you with?'],
      ['Closing', 'Thanks for reaching out, {{first_name}}! Have a great day.'],
    ],
    rule: { name: 'Pricing question', keywords: 'price, pricing, cost, quote', reply: 'Thanks {{first_name}}! A team member will send you our pricing shortly.', stage: 'In progress', tag: 'pricing' },
    template: { name: 'sample_followup', body: 'Hi {{1}}, this is {{2}} from the team. Just checking in: do you still need help with your request? Reply YES and we will pick it up.' },
    sample: { text: 'Hi, can you send me your pricing?', keyword: 'price' },
  },

  sales: {
    label: 'Sales',
    stages: ['New lead', 'Qualified', 'Proposal sent', 'Negotiation', 'Won', 'Lost'],
    welcome_text: 'Hi {{first_name}}, thanks for your interest in {{company}}! A member of our sales team will be with you shortly. What are you looking for?',
    after_hours_text: AFTER_HOURS('sales team'),
    canned: [
      ['Qualify', 'Thanks {{first_name}}! To recommend the right option, could you tell me your budget and when you need it?'],
      ['Send quote', 'Hi {{first_name}}, here is your quote. Let me know if you have any questions.'],
      ['Book a call', 'Would you like a quick call to go through the options? Which time suits you?'],
      ['Follow up', 'Hi {{first_name}}, just following up on the proposal we sent. Any questions I can answer?'],
      ['Thank you', 'Thank you for your order, {{first_name}}! We will confirm the details shortly.'],
    ],
    rule: { name: 'Quote request', keywords: 'price, quote, cost, offer', reply: 'Thanks {{first_name}}! We are preparing a quote for you.', stage: 'Qualified', tag: 'quote-request' },
    template: { name: 'sample_lead_followup', body: 'Hi {{1}}, this is {{2}} from the team. Are you still interested in our offer? Reply YES and we will send you the details.' },
    sample: { text: 'Hi, I would like a quote for 50 units.', keyword: 'quote' },
  },

  support: {
    label: 'Customer support',
    stages: ['New', 'Open', 'Waiting on customer', 'Escalated', 'Resolved'],
    welcome_text: 'Hi {{first_name}}, thanks for contacting {{company}} support! An agent will reply shortly. Please describe the issue and include your order or account number if you have one.',
    after_hours_text: AFTER_HOURS('support team'),
    canned: [
      ['Ask for order number', 'Could you please share your order or account number so I can look into this?'],
      ['Ask for screenshot', 'Could you send a screenshot or photo of the problem? It helps us fix it faster.'],
      ['Investigating', 'Thanks {{first_name}}, I am checking this with the team and will get back to you shortly.'],
      ['Resolved', 'Good news, {{first_name}}: this is now fixed. Is there anything else we can help with?'],
      ['Refund started', 'Your refund has been started. It usually reaches your account within 5 to 10 working days.'],
    ],
    rule: { name: 'Refund request', keywords: 'refund, return, money back', reply: 'Sorry to hear that, {{first_name}}. Please share your order number and an agent will help with your refund.', stage: 'Open', tag: 'refund' },
    template: { name: 'sample_ticket_followup', body: 'Hi {{1}}, this is {{2}} from the support team. Is your issue resolved? Reply YES if you still need help.' },
    sample: { text: 'Hi, my order arrived damaged and I want a refund.', keyword: 'refund' },
  },

  recruitment: {
    label: 'Recruitment',
    stages: ['New', 'Screening', 'Interview', 'Offer', 'Hired', 'Rejected'],
    welcome_text:
      'Hi {{first_name}}, thanks for contacting the {{company}} recruitment team! A recruiter will reply shortly. Meanwhile, please tell us which role you are applying for and send your CV.',
    after_hours_text: AFTER_HOURS('recruitment team'),
    canned: [
      ['Ask for CV', 'Thanks {{first_name}}! Could you please send your latest CV (PDF or Word) here?'],
      ['Ask for role', 'Which position are you applying for, and where did you see the vacancy?'],
      ['Interview invite', 'Hi {{first_name}}, we would like to invite you to an interview. Which of these times suits you best?'],
      ['Received, under review', 'Thank you, {{first_name}}. We have received your application and the team is reviewing it. We will update you within 3 working days.'],
      ['Not selected', 'Hi {{first_name}}, thank you for your interest. After careful review we will not be moving forward with your application this time. We wish you the best in your search.'],
    ],
    rule: { name: 'CV received', keywords: 'cv, resume, attached', reply: 'Thanks {{first_name}}, we have your CV. A recruiter will review it and get back to you.', stage: 'Screening', tag: 'cv-received' },
    template: { name: 'sample_application_followup', body: 'Hi {{1}}, this is {{2}} from the recruitment team. Are you still interested in the position? Reply YES to continue your application.' },
    sample: { text: 'Hi, I saw your job post for a warehouse supervisor. Here is my CV.', keyword: 'CV' },
  },

  real_estate: {
    label: 'Real estate',
    stages: ['New enquiry', 'Viewing booked', 'Offer made', 'Under contract', 'Closed', 'Lost'],
    welcome_text: 'Hi {{first_name}}, thanks for contacting {{company}}! An agent will reply shortly. Which property are you interested in, and are you looking to buy or rent?',
    after_hours_text: AFTER_HOURS('team'),
    canned: [
      ['Ask requirements', 'What area, budget and number of bedrooms are you looking for?'],
      ['Book viewing', 'Hi {{first_name}}, would you like to book a viewing? Which day and time suit you?'],
      ['Send listing', 'Here are the details of the property. Let me know if you would like to see it.'],
      ['Viewing reminder', 'Reminder: your viewing is coming up. Reply here if you need to change the time.'],
      ['Offer received', 'Thanks {{first_name}}, we have received your offer and will pass it to the owner today.'],
    ],
    rule: { name: 'Viewing request', keywords: 'viewing, visit, see the property', reply: 'Thanks {{first_name}}! An agent will contact you to book a viewing.', stage: 'Viewing booked', tag: 'viewing' },
    template: { name: 'sample_property_followup', body: 'Hi {{1}}, this is {{2}} from the team. Are you still looking for a property? Reply YES and we will send you new listings.' },
    sample: { text: 'Hi, can I book a viewing for the 2-bedroom flat?', keyword: 'viewing' },
  },

  healthcare: {
    label: 'Healthcare / clinic',
    stages: ['New', 'Appointment requested', 'Booked', 'Completed', 'Follow-up', 'Cancelled'],
    welcome_text: 'Hi {{first_name}}, thanks for contacting {{company}}. Our team will reply shortly. For medical emergencies, please call your local emergency number.',
    after_hours_text: `Thanks for your message, {{first_name}}. Our clinic is closed right now (opening hours: {{hours}}). We'll reply when we open. For emergencies, please call your local emergency number.`,
    canned: [
      ['Book appointment', 'Hi {{first_name}}, which day and time would suit you for an appointment?'],
      ['Confirm appointment', 'Your appointment is confirmed. Please arrive 10 minutes early.'],
      ['Reminder', 'Reminder: you have an appointment with us tomorrow. Reply here if you need to reschedule.'],
      ['Reschedule', 'No problem, {{first_name}}. Which other day and time would suit you?'],
      ['Results ready', 'Hi {{first_name}}, your results are ready. Please book a follow-up appointment to discuss them.'],
    ],
    rule: { name: 'Appointment request', keywords: 'appointment, book, booking', reply: 'Thanks {{first_name}}! Our reception team will help you book an appointment.', stage: 'Appointment requested', tag: 'appointment' },
    template: { name: 'sample_appointment_reminder', body: 'Hi {{1}}, this is {{2}} from the team. This is a reminder about your upcoming appointment. Reply YES to confirm.' },
    sample: { text: 'Hello, I would like to book an appointment next week.', keyword: 'appointment' },
  },

  education: {
    label: 'Education / training',
    stages: ['New enquiry', 'Info sent', 'Application', 'Enrolled', 'Not enrolled'],
    welcome_text: 'Hi {{first_name}}, thanks for contacting {{company}}! Our admissions team will reply shortly. Which course or program are you interested in?',
    after_hours_text: AFTER_HOURS('admissions team'),
    canned: [
      ['Course info', 'Hi {{first_name}}, here are the details of the course, including dates and fees.'],
      ['Ask background', 'Could you tell us a little about your background and what you hope to learn?'],
      ['How to apply', 'You can apply by sending us your details here. We will guide you through the next steps.'],
      ['Enrollment confirmed', 'Congratulations, {{first_name}}! Your enrollment is confirmed. We will send you the start details soon.'],
      ['Payment reminder', 'Hi {{first_name}}, a reminder that your course fee is due soon. Let us know if you have any questions.'],
    ],
    rule: { name: 'Fees question', keywords: 'fee, fees, price, cost', reply: 'Thanks {{first_name}}! We will send you the fees and payment options shortly.', stage: 'Info sent', tag: 'fees' },
    template: { name: 'sample_enquiry_followup', body: 'Hi {{1}}, this is {{2}} from the team. Are you still interested in joining one of our courses? Reply YES for more information.' },
    sample: { text: 'Hi, what are the fees for the evening course?', keyword: 'fees' },
  },

  hospitality: {
    label: 'Hospitality / restaurant',
    stages: ['New', 'Booking requested', 'Confirmed', 'Completed', 'Cancelled'],
    welcome_text: 'Hi {{first_name}}, thanks for contacting {{company}}! Our team will reply shortly. Would you like to make a booking?',
    after_hours_text: AFTER_HOURS('team'),
    canned: [
      ['Booking details', 'Happy to help, {{first_name}}! For which date, time and number of guests?'],
      ['Booking confirmed', 'Your booking is confirmed. We look forward to welcoming you!'],
      ['Fully booked', 'Sorry, we are fully booked at that time. Would another time work for you?'],
      ['Directions', 'You can find us here. Let us know if you need directions.'],
      ['Thank you', 'Thank you for visiting us, {{first_name}}! We hope to see you again soon.'],
    ],
    rule: { name: 'Booking request', keywords: 'book, booking, reservation, table, room', reply: 'Thanks {{first_name}}! Please tell us the date, time and number of guests.', stage: 'Booking requested', tag: 'booking' },
    template: { name: 'sample_booking_reminder', body: 'Hi {{1}}, this is {{2}} from the team. This is a reminder about your booking. Reply YES to confirm.' },
    sample: { text: 'Hi, can I book a table for 4 on Friday at 8pm?', keyword: 'book' },
  },
};

export const DEFAULT_INDUSTRY = 'general';
export const industryOf = (key) => INDUSTRIES[key] || INDUSTRIES[DEFAULT_INDUSTRY];

/** What the browser needs: labels for the sign-up picker and the simulator's example message. */
export const publicIndustries = () =>
  Object.entries(INDUSTRIES).map(([key, i]) => ({ key, label: i.label, sample: i.sample }));
