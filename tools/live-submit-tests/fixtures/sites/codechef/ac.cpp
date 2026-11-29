#include <iostream>

int main() {
    int tests;
    std::cin >> tests;
    while (tests-- > 0) {
        long long a, b;
        std::cin >> a >> b;
        std::cout << a + b << '\n';
    }
}
