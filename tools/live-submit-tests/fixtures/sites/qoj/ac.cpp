#include <iostream>
#include <string>
#include <vector>

int main() {
    long long a, b;
    std::cin >> a >> b;
    std::vector<std::string> operations;
    while (a != b) {
        while (a % 2 == 0) {
            operations.push_back("B+=B");
            a /= 2;
        }
        while (b % 2 == 0) {
            operations.push_back("A+=A");
            b /= 2;
        }
        if (a == b) break;
        if (a < b) {
            operations.push_back("B+=A");
            b += a;
        } else {
            operations.push_back("A+=B");
            a += b;
        }
    }
    std::cout << operations.size() << '\n';
    for (const std::string& operation : operations)
        std::cout << operation << '\n';
}
