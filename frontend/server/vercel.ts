// The assistant as a Vercel function, for a hosted copy. The key is read from
// the project's environment settings and never reaches the page.
import { connect, handler } from "./assistant.js";

export default handler(connect(process.env.OPENAI_API_KEY?.trim()));
