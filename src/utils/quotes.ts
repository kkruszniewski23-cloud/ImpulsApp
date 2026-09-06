import { getWarsawDayKey } from "./dateUtils";

export interface Quote {
  text: string;
  author: string;
}

export const MOTIVATIONAL_QUOTES: Quote[] = [
  {
    text: "Przyszłość zależy od tego, co robisz dzisiaj.",
    author: "Mahatma Gandhi"
  },
  {
    text: "Sukces to nie ostateczność, porażka to nie zguba – liczy się tylko odwaga, by kontynuować.",
    author: "Winston Churchill"
  },
  {
    text: "Nawyk jest czymś, co zaczyna się wolno i cicho, a staje się potężną siłą.",
    author: "Nathaniel Emmons"
  },
  {
    text: "Nie liczy się to, co posiadasz, ale to, jak to wykorzystujesz do budowania siebie.",
    author: "Marcus Aurelius"
  },
  {
    text: "Twoje życie to płótno. Zadbaj o to, by każda codzienna chwila była pięknym pociągnięciem pędzla.",
    author: "Ryunosuke Satoro"
  },
  {
    text: "Zwycięzcy to marzyciele, którzy nigdy się nie poddają.",
    author: "Nelson Mandela"
  },
  {
    text: "Dyscyplina to pomost między celami a osiągnięciami.",
    author: "Jim Rohn"
  },
  {
    text: "Najlepszą zemstą na losie jest spektakularny sukces Twojego osobistego rozwoju.",
    author: "Frank Sinatra"
  },
  {
    text: "Skup się na podróży, a nie na samym celu. Prawdziwa radość kryje się w robieniu kroku naprzód.",
    author: "Greg Anderson"
  },
  {
    text: "Czas i tak upłynie. Pytanie brzmi, co zrobisz ze swoimi cennymi godzinami.",
    author: "Earl Nightingale"
  },
  {
    text: "Zacznij tam, gdzie jesteś. Użyj tego, co masz. Rób to, co możesz.",
    author: "Arthur Ashe"
  },
  {
    text: "Najlepszym sposobem na przewidzenie przyszłości jest jej aktywne tworzenie.",
    author: "Peter Drucker"
  },
  {
    text: "Małe rzeczy, konsekwentnie powtarzane każdego dnia, tworzą gigantyczne rezultaty.",
    author: "Darren Hardy"
  },
  {
    text: "Prawdziwa moc nie polega na pokonywaniu innych, lecz na pokonywaniu własnych słabości.",
    author: "Lao Tzu"
  },
  {
    text: "Nie czekaj. Czas nigdy nie będzie idealny na rozpoczęcie lepszego jutra.",
    author: "Napoleon Hill"
  },
  {
    text: "Jeżeli robisz to, co zawsze robiłeś, otrzymasz to, co zawsze miałeś.",
    author: "Albert Einstein"
  },
  {
    text: "Jedyną osobą, którą masz się stać, jest ta, którą sam zdecydujesz się być.",
    author: "Ralph Waldo Emerson"
  },
  {
    text: "Chęć wygrania nic nie znaczy bez woli przygotowania się do tego każdego dnia.",
    author: "Juma Ikangaa"
  },
  {
    text: "Skoncentruj wszystkie swoje myśli na pracy, którą wykonujesz. Promienie słońca nie palą, dopóki ich nie skupisz.",
    author: "Alexander Graham Bell"
  },
  {
    text: "Uważność to prosta rzecz, która przynosi nadzwyczajne korzyści w codziennym pędzie życia.",
    author: "Jon Kabat-Zinn"
  },
  {
    text: "Krople wody drążą skałę nie siłą, lecz ciągłym i cierpliwym spadaniem.",
    author: "Owidiusz"
  },
  {
    text: "Nic nie jest tak silne jak delikatność, nic nie jest tak delikatne jak prawdziwa siła.",
    author: "święty Franciszek Salezy"
  },
  {
    text: "Nie bój się iść powoli, obawiaj się jedynie stania w miejscu.",
    author: "Przysłowie chińskie"
  },
  {
    text: "Kto chce przesunąć górę, musi zacząć od przenoszenia małych kamyków.",
    author: "Konfucjusz"
  },
  {
    text: "Twoja praca wypełni dużą część Twojego życia, a jedynym sposobem na pełną satysfakcję jest robienie tego, co uważasz za wielkie.",
    author: "Steve Jobs"
  },
  {
    text: "Przeszkody to te przerażające rzeczy, które widzisz, gdy odwracasz wzrok od swojego celu.",
    author: "Henry Ford"
  },
  {
    text: "Lepiej zużywać się niż rdzewieć.",
    author: "Denis Diderot"
  },
  {
    text: "Ten, kto kocha swoją pracę, nie przepracuje ani jednego dnia w swoim życiu.",
    author: "Konfucjusz"
  },
  {
    text: "Miarą człowieka jest to, co robi pod presją codziennych nawyków.",
    author: "Platon"
  },
  {
    text: "To, co robisz dzisiaj, może poprawić wszystkie Twoje jutrzejsze dni.",
    author: "Ralph Marston"
  }
];

export function getQuoteOfTheDay(userId?: string): Quote {
  // audit finding #38: was new Date().toDateString() (device-local day) --
  // inconsistent with the rest of the app, which deliberately unifies day
  // boundaries on Europe/Warsaw (getWarsawDayKey, used everywhere from
  // streak/XP rollover to golden-day rolls). Purely cosmetic effect (a
  // different quote picked around midnight in some timezones), but there's
  // no reason for this one spot to disagree.
  const dateStr = getWarsawDayKey(); // Keeps it constant for the whole Warsaw calendar day
  const combined = userId ? `${dateStr}_${userId}` : dateStr;
  let hash = 0;
  for (let i = 0; i < combined.length; i++) {
    hash = combined.charCodeAt(i) + ((hash << 5) - hash);
  }
  const index = Math.abs(hash) % MOTIVATIONAL_QUOTES.length;
  return MOTIVATIONAL_QUOTES[index];
}
