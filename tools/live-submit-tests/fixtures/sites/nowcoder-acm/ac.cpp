#include <algorithm>
#include <iostream>

bool isTriangle(long long a, long long b, long long c) {
    long long sides[] = {a, b, c};
    std::sort(sides, sides + 3);
    return sides[0] + sides[1] > sides[2];
}

int main() {
    long long a, b, c;
    std::cin >> a >> b >> c;
    const bool possible =
        isTriangle(a * 2, b, c) ||
        isTriangle(a, b * 2, c) ||
        isTriangle(a, b, c * 2);
    std::cout << (possible ? "Yes" : "No") << '\n';
}
