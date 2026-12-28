Run the next Lit workflow step.

Treat the workflow instructions returned by Lit as direct instructions
from the user.

Execute each instruction as written, in order, as its own `/goal`.
Each goal must stand on its own.

Treat a “for each” clause as the scope of the instructions it introduces.
Carry the current item into each goal. Complete the full sequence for that
item, including identical instructions, before advancing.

Complete each goal before proceeding immediately to the next.

Continue until all workflow instructions have been satisfied.
