void overflow_stack();
void (*volatile recurse)() = overflow_stack;
volatile char observed;

void overflow_stack() {
    volatile char frame[4096] = {};
    // The indirect call and post-call read keep each stack frame alive.
    recurse();
    observed = frame[0];
}

int main() {
    overflow_stack();
}
