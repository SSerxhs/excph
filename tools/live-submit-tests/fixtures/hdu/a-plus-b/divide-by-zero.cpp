int main() {
    unsigned int dividend = 42, remainder = 0, divisor = 0;
    // Execute CPU division; C++ division by zero could be optimized away.
    __asm__ __volatile__("divl %2"
                         : "+a"(dividend), "+d"(remainder)
                         : "r"(divisor)
                         : "cc");
}
