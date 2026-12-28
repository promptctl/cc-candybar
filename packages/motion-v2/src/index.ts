// [LAW:composability] Operations take their dependencies as values, even outside a world.
export type Operation<Input, Output> = (input: Input) => Output;
