#include <iostream>

int main() {
    int value;
    std::cin >> value;

    int steps = 0;
    while (value != 1) {
        value = value % 2 == 0 ? value / 2 : (3 * value + 1) / 2;
        ++steps;
    }
    std::cout << steps << '\n';
}
